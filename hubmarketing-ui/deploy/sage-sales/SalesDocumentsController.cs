using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Objets100cLib;
using SageStockApi.Services;

namespace SageStockApi.Controllers;

public sealed record SalesLineInput(string ArticleRef, decimal Quantity, decimal? DiscountPercent, string DepotCode);
public sealed record SalesDocumentInput(Guid RequestId, string Database, string Type, string ClientCode, string SellerCode, string? Note, IReadOnlyList<SalesLineInput> Lines);
public sealed record SalesDocumentResult(Guid RequestId, string Database, string Piece, string Type, int Lines, decimal TotalHt, decimal TotalTtc);

[ApiController]
[Route("api/sage/sales")]
public sealed class SalesDocumentsController(
    ISageConnectionFactory factory, ISageDatabaseContext database, IConfiguration config,
    ILogger<SalesDocumentsController> logger) : ControllerBase
{
    private static readonly object Gate = new();
    private bool Local() => HttpContext.Connection.RemoteIpAddress is { } ip && IPAddress.IsLoopback(ip);
    private bool RealProvider() => new[] { "Hybrid", "ObjetMetier" }.Contains(config["Sage:Provider"], StringComparer.OrdinalIgnoreCase);

    [HttpGet("status")]
    public IActionResult Status() => !Local() ? StatusCode(403) : Ok(new {
        ok = RealProvider(), database = database.ActiveDatabaseName, salesVersion = 1,
        error = RealProvider() ? "" : "Le connecteur de vente exige un fournisseur Sage réel."
    });

    [HttpPost("documents")]
    public IActionResult Create([FromBody] SalesDocumentInput input)
    {
        if (!Local()) return StatusCode(403);
        if (!RealProvider()) return StatusCode(503, new { error = "Aucune création de vente en mode simulé." });
        if (input.RequestId == Guid.Empty || input.Type is not ("DEVIS" or "BC") ||
            string.IsNullOrWhiteSpace(input.ClientCode) || string.IsNullOrWhiteSpace(input.SellerCode) ||
            input.Lines is null || input.Lines.Count is < 1 or > 200 ||
            input.Lines.Any(l => string.IsNullOrWhiteSpace(l.ArticleRef) || string.IsNullOrWhiteSpace(l.DepotCode) ||
                l.Quantity <= 0 || l.Quantity > 100000 || l.DiscountPercent is < 0 or > 100))
            return BadRequest(new { error = "Client, vendeur, dépôt et lignes valides sont obligatoires." });

        lock (Gate)
        {
            if (!string.Equals(input.Database, database.ActiveDatabaseName, StringComparison.OrdinalIgnoreCase))
                return Conflict(new { error = "La base du connecteur ne correspond pas à la base demandée." });
            var directory = Path.Combine(AppContext.BaseDirectory, "data", "sales-requests");
            Directory.CreateDirectory(directory);
            var dbKey = Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(input.Database.ToUpperInvariant())))[..16];
            var file = Path.Combine(directory, dbKey + "-" + input.RequestId.ToString("N") + ".json");
            var hash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(input)));
            if (System.IO.File.Exists(file))
            {
                var previous = JsonSerializer.Deserialize<Receipt>(System.IO.File.ReadAllText(file));
                if (previous?.Hash != hash) return Conflict(new { error = "Cette demande a déjà été utilisée avec un autre contenu." });
                if (previous.Result is not null) return Ok(previous.Result);
                return Conflict(new { uncertain = true, error = "Envoi précédent à vérifier dans Sage. Aucun nouvel envoi automatique." });
            }
            void Save(Receipt receipt)
            {
                var temporary = file + ".tmp";
                System.IO.File.WriteAllText(temporary, JsonSerializer.Serialize(receipt));
                System.IO.File.Move(temporary, file, true);
            }
            BSCIALApplication100cClass? app = null;
            var processing = false;
            try
            {
                app = factory.Open();
                if (!string.Equals(app.CompanyDatabaseName, input.Database, StringComparison.OrdinalIgnoreCase))
                    return Conflict(new { error = "La connexion Sage a changé de base. Aucun document créé." });
                var clients = app.CptaApplication.FactoryClient;
                if (!clients.ExistNumero(input.ClientCode)) return BadRequest(new { error = "Client Sage introuvable." });
                var client = (IBOClient3)clients.ReadNumero(input.ClientCode);
                if (client.CT_Sommeil) return BadRequest(new { error = "Ce client Sage est en sommeil." });
                var seller = app.CptaApplication.FactoryCollaborateur.List.Cast<IBOCollaborateur>()
                    .FirstOrDefault(c => string.Equals(c.Matricule, input.SellerCode, StringComparison.OrdinalIgnoreCase) || string.Equals((c.Nom.Trim() + " " + c.Prenom.Trim()).Trim(), input.SellerCode, StringComparison.OrdinalIgnoreCase));
                if (seller is null) return BadRequest(new { error = "Vendeur Sage introuvable." });
                var depots = app.FactoryDepot.List.Cast<IBODepot3>().ToList();
                var nativeType = input.Type == "DEVIS" ? DocumentType.DocumentTypeVenteDevis : DocumentType.DocumentTypeVenteCommande;
                var process = app.CreateProcess_Document(nativeType);
                process.Transactional = true;
                var document = (IBODocumentVente3)process.Document;
                document.SetDefaultClient(client);
                document.DO_Date = DateTime.Now;
                document.Collaborateur = seller;
                // Numérotation : souche du dépôt choisi sur la première ligne, Magenta à défaut. À poser avant le
                // dépôt, sinon Sage garde la souche par défaut du compte client (Normandie, « NM… »).
                var firstDepot = depots.FirstOrDefault(d => string.Equals(d.DE_Code.Trim(), input.Lines[0].DepotCode.Trim(), StringComparison.OrdinalIgnoreCase)
                    || string.Equals(d.DE_Intitule.Trim(), input.Lines[0].DepotCode.Trim(), StringComparison.OrdinalIgnoreCase));
                var magenta = depots.FirstOrDefault(d => string.Equals(d.DE_Code.Trim(), "MGT", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(d.DE_Intitule.Trim(), "MAGENTA", StringComparison.OrdinalIgnoreCase));
                var numberingDepot = firstDepot is not null && SoucheFor(firstDepot) is not null ? firstDepot : magenta;
                document.DO_Souche = numberingDepot is not null && SoucheFor(numberingDepot) is { } souche ? souche : MagentaSouche();
                if (numberingDepot is not null) document.DepotStockage = numberingDepot;
                if (!string.IsNullOrWhiteSpace(input.Note)) document.DO_Ref = input.Note.Trim()[..Math.Min(17, input.Note.Trim().Length)];
                foreach (var item in input.Lines)
                {
                    if (!app.FactoryArticle.ExistReference(item.ArticleRef))
                        return BadRequest(new { error = "Article Sage introuvable : " + item.ArticleRef });
                    var depot = depots.FirstOrDefault(d => string.Equals(d.DE_Code.Trim(), item.DepotCode.Trim(), StringComparison.OrdinalIgnoreCase)
                        || string.Equals(d.DE_Intitule.Trim(), item.DepotCode.Trim(), StringComparison.OrdinalIgnoreCase));
                    if (depot is null) return BadRequest(new { error = "Dépôt Sage introuvable : " + item.DepotCode });
                    var line = (IBODocumentVenteLigne3)document.FactoryDocumentLigne.Create();
                    line.SetDefaultArticleReference(item.ArticleRef, (double)item.Quantity);
                    line.DL_Qte = (double)item.Quantity;
                    if (item.DiscountPercent.HasValue)
                    {
                        // null conserve le tarif/remise client Sage ; une valeur explicite le remplace.
                        for (short level = 1; level <= 3; level++)
                        {
                            var discount = line.Remise.Remise[level];
                            discount.REM_Type = RemiseType.RemiseTypePourcent;
                            discount.REM_Valeur = level == 1 ? (double)item.DiscountPercent.Value : 0d;
                        }
                    }
                    line.Depot = depot;
                    line.Collaborateur = seller;
                    line.WriteDefault();
                }
                if (!process.CanProcess)
                {
                    var messages = process.Errors.Cast<IFailInfo>().Select(e => e.Text);
                    return BadRequest(new { error = "Sage refuse le document : " + string.Join(" | ", messages) });
                }
                Save(new(hash, null));
                processing = true;
                process.Process();
                var resultDocument = (IBODocumentVente3)process.DocumentResult;
                var piece = resultDocument.DO_Piece?.Trim();
                if (string.IsNullOrWhiteSpace(piece)) throw new InvalidOperationException("Sage n'a pas renvoyé le numéro de pièce.");
                var result = new SalesDocumentResult(input.RequestId, input.Database, piece, input.Type, input.Lines.Count,
                    (decimal)resultDocument.DO_TotalHTNet, (decimal)resultDocument.DO_TotalTTC);
                Save(new(hash, result));
                return Ok(result);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Création vente {RequestId}, résultat incertain={Uncertain}", input.RequestId, processing);
                return StatusCode(processing ? 409 : 400, new {
                    uncertain = processing,
                    error = processing ? "Envoi interrompu : vérifiez Sage avant toute nouvelle création. Demande " + input.RequestId
                        : "Création refusée : " + ex.Message
                });
            }
            finally { if (app is not null) factory.Close(app); }
        }
    }
    // Même table que la caisse (SalesInvoicesController) : Checkout:SoucheByDepot:<code>, sinon MGT = 3, NO = 2.
    private short? SoucheFor(IBODepot3 depot)
    {
        var code = depot.DE_Code.Trim();
        if (short.TryParse(config["Checkout:SoucheByDepot:" + code], out var configured)) return configured;
        return code.ToUpperInvariant() switch { "MGT" => 3, "NO" => 2, _ => null };
    }
    private short MagentaSouche() => short.TryParse(config["Checkout:SoucheByDepot:MGT"], out var s) ? s : (short)3;
    private sealed record Receipt(string Hash, SalesDocumentResult? Result);
}
