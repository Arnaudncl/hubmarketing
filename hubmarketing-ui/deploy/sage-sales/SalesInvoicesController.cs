using System.Collections;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Objets100cLib;
using SageStockApi.Services;

namespace SageStockApi.Controllers;

public sealed record InvoiceInstallmentInput(DateTime Date, decimal Amount);
public sealed record InvoicePaymentInput(string Mode, decimal Amount, string? Reference, IReadOnlyList<InvoiceInstallmentInput>? Schedule);
public sealed record SalesInvoiceInput(Guid RequestId, string Database, string ClientCode, string SellerCode, string? Note, DateTime SoldAt,
    IReadOnlyList<SalesLineInput> Lines, IReadOnlyList<InvoicePaymentInput> Payments, string? Type = null);
public sealed record SalesBalanceInput(Guid RequestId, string Database, string OrderPiece, string? Note, DateTime SoldAt, IReadOnlyList<InvoicePaymentInput> Payments);
public sealed record InvoiceSettlementResult(string Piece, string Mode, DateTime Date, decimal Amount);
public sealed record SalesInvoiceResult(Guid RequestId, string Database, string Piece, int Lines, decimal TotalHt, decimal TotalTtc,
    decimal Paid, decimal Gap, bool NeedsReview, IReadOnlyList<InvoiceSettlementResult> Settlements);

/// <summary>
/// Vente encaissée : une facture et ses règlements, par les processus natifs Sage (aucun INSERT).
/// Facture et règlements ne forment pas une seule transaction : chaque étape est inscrite dans un reçu, pour reprendre
/// une relance après la dernière étape confirmée, sans jamais recréer la facture.
/// Une carte en plusieurs fois donne un règlement par échéance en mode « CB Différé », comme les ventes déjà saisies.
/// Type « BC » : un bon de commande avec acompte facultatif et partiel, selon le même principe.
/// </summary>
[ApiController]
[Route("api/sage/sales/invoices")]
public sealed class SalesInvoicesController(
    ISageConnectionFactory factory, ISageDatabaseContext database, IConfiguration config,
    ILogger<SalesInvoicesController> logger) : ControllerBase
{
    private const string Deferred = "carteDiffere";
    private static readonly object Gate = new();
    private static readonly Dictionary<string, (string Reglement, string Journal)> DefaultModes = new(StringComparer.OrdinalIgnoreCase)
    {
        ["especes"] = ("Espèces", "CAMAES"),
        ["carte"] = ("CB", "CAMACB"),
        ["cheque"] = ("Chèque", "CAMACH"),
        ["virement"] = ("Virement", "SG"),
        [Deferred] = ("CB Différé", "CBDIFF"),
    };

    private sealed record Settlement(string Mode, DateTime Date, decimal Amount, string? Reference);
    private sealed record Receipt(string Hash, string Stage, string? Piece, decimal TotalHt, decimal TotalTtc,
        IReadOnlyList<InvoiceSettlementResult> Settled, SalesInvoiceResult? Result);

    private bool Local() => HttpContext.Connection.RemoteIpAddress is { } ip && IPAddress.IsLoopback(ip);
    private bool RealProvider() => new[] { "Hybrid", "ObjetMetier" }.Contains(config["Sage:Provider"], StringComparer.OrdinalIgnoreCase);

    private (string Reglement, string Journal) ModeConfig(string mode)
    {
        var section = config.GetSection("Checkout:Modes:" + mode);
        var fallback = DefaultModes[mode];
        return (section["Reglement"] ?? fallback.Reglement, section["Journal"] ?? fallback.Journal);
    }

    [HttpGet("status")]
    public IActionResult Status() => !Local() ? StatusCode(403) : Ok(new {
        ok = RealProvider(), database = database.ActiveDatabaseName, invoiceVersion = 1,
        error = RealProvider() ? "" : "Le connecteur de vente exige un fournisseur Sage réel."
    });

    private static bool IsOrder(SalesInvoiceInput input) => string.Equals(input.Type, "BC", StringComparison.OrdinalIgnoreCase);

    private static string? Validate(SalesInvoiceInput input)
    {
        if (input.Type is not (null or "FA" or "BC")) return "Type de document invalide.";
        if (input.RequestId == Guid.Empty || string.IsNullOrWhiteSpace(input.ClientCode) || string.IsNullOrWhiteSpace(input.SellerCode) ||
            input.Lines is null || input.Lines.Count is < 1 or > 200 ||
            input.Lines.Any(l => string.IsNullOrWhiteSpace(l.ArticleRef) || string.IsNullOrWhiteSpace(l.DepotCode) ||
                l.Quantity <= 0 || l.Quantity > 100000 || l.DiscountPercent is < 0 or > 100))
            return "Client, vendeur, dépôt et lignes valides sont obligatoires.";
        if (input.SoldAt == default || input.SoldAt.Date > DateTime.Today || input.SoldAt.Date < DateTime.Today.AddDays(-60))
            return "Date de vente absente ou hors de la période acceptée (60 jours).";
        if (input.Payments is null || input.Payments.Count > 8 || (input.Payments.Count == 0 && !IsOrder(input)))
            return "La facture doit comporter entre 1 et 8 règlements, la commande au plus 8 acomptes.";
        return ValidatePayments(input.Payments, input.SoldAt);
    }

    private static string? ValidatePayments(IReadOnlyList<InvoicePaymentInput> payments, DateTime soldAt)
    {
        foreach (var p in payments)
        {
            if (p.Mode == Deferred || !DefaultModes.ContainsKey(p.Mode ?? "") || p.Amount <= 0) return "Mode ou montant de règlement invalide.";
            if (p.Schedule is null) continue;
            if (!string.Equals(p.Mode, "carte", StringComparison.OrdinalIgnoreCase) || p.Schedule.Count is < 2 or > 4)
                return "Le paiement en plusieurs fois est réservé à la carte, en 2 à 4 échéances.";
            if (p.Schedule.Sum(s => s.Amount) != p.Amount || p.Schedule.Any(s => s.Amount <= 0))
                return "La somme des échéances doit égaler le règlement.";
            if (p.Schedule[0].Date.Date < soldAt.Date || p.Schedule.Zip(p.Schedule.Skip(1)).Any(x => x.Second.Date <= x.First.Date))
                return "Les échéances doivent suivre la vente, dans l’ordre chronologique.";
        }
        return null;
    }

    private static List<Settlement> Flatten(IReadOnlyList<InvoicePaymentInput> payments, DateTime soldAt) => payments.SelectMany(p => p.Schedule is null
        ? new[] { new Settlement(p.Mode, soldAt.Date, p.Amount, p.Reference) }
        : p.Schedule.Select(s => new Settlement(Deferred, s.Date.Date, s.Amount, p.Reference))).ToList();

    private static string RefusalReason(string message) => message.Contains("stock", StringComparison.OrdinalIgnoreCase) ? "stock" : "refus";

    // Modes et journaux contrôlés avant toute écriture : une erreur de paramétrage ne laisse aucune pièce.
    private Dictionary<string, (IBPReglement3 Mode, IBOJournal3 Journal)> ResolveModes(BSCPTAApplication100c cpta, IEnumerable<Settlement> settlements, out string? error)
    {
        error = null;
        var modes = cpta.FactoryReglement.List.Cast<IBPReglement3>().ToList();
        var resolved = new Dictionary<string, (IBPReglement3 Mode, IBOJournal3 Journal)>(StringComparer.OrdinalIgnoreCase);
        foreach (var key in settlements.Select(s => s.Mode).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var (reglement, journal) = ModeConfig(key);
            var mode = modes.FirstOrDefault(m => string.Equals(m.R_Intitule.Trim(), reglement, StringComparison.OrdinalIgnoreCase));
            if (mode is null) { error = "Mode de règlement Sage introuvable : " + reglement; return resolved; }
            if (!cpta.FactoryJournal.ExistNumero(journal)) { error = "Journal Sage introuvable : " + journal; return resolved; }
            resolved[key] = (mode, cpta.FactoryJournal.ReadNumero(journal));
        }
        return resolved;
    }

    // Enregistre le règlement puis l'impute sur la facture. L'appelant inscrit l'étape « en cours » avant cet appel.
    private static string RegisterSettlement(BSCIALApplication100cClass app, IBODocumentVente3 invoice, IBOTiersPart3 client, Settlement settlement,
        IBPReglement3 mode, IBOJournal3 journal, string? note)
    {
        var reglement = (IBODocumentReglement)app.FactoryDocumentReglement.Create();
        reglement.TiersPayeur = client;
        reglement.RG_Date = settlement.Date;
        reglement.Reglement = mode;
        reglement.Journal = journal;
        reglement.RG_Montant = (double)settlement.Amount;
        reglement.RG_Libelle = Clip("Règlt caisse " + note, 35);
        if (!string.IsNullOrWhiteSpace(settlement.Reference)) reglement.RG_Reference = Clip(settlement.Reference, 17);
        reglement.WriteDefault();
        var pay = app.CreateProcess_ReglerEcheances();
        pay.Reglement = reglement;
        var remaining = settlement.Amount;
        foreach (var due in OpenInstallments(invoice))
        {
            if (remaining <= 0) break;
            var part = Math.Min(remaining, due.Open);
            pay.AddDocumentEcheanceMontant(due.Item, (double)part);
            remaining -= part;
        }
        if (remaining > 0) throw new InvalidOperationException("Échéances Sage insuffisantes pour imputer " + settlement.Amount + " F.");
        if (!pay.CanProcess)
            throw new InvalidOperationException("Sage refuse l'imputation : " + string.Join(" | ", pay.Errors.Cast<IFailInfo>().Select(e => e.Text)));
        pay.Process();
        return pay.Reglement.RG_Piece?.Trim() ?? "";
    }

    private static string Clip(string? value, int max)
    {
        var text = (value ?? "").Trim();
        return text.Length <= max ? text : text[..max];
    }

    [HttpPost]
    public IActionResult Create([FromBody] SalesInvoiceInput input)
    {
        if (!Local()) return StatusCode(403);
        if (!RealProvider()) return StatusCode(503, new { error = "Aucune création de vente en mode simulé." });
        var invalid = Validate(input);
        if (invalid is not null) return BadRequest(new { error = invalid });

        lock (Gate)
        {
            if (!string.Equals(input.Database, database.ActiveDatabaseName, StringComparison.OrdinalIgnoreCase))
                return Conflict(new { error = "La base du connecteur ne correspond pas à la base demandée." });
            var directory = Path.Combine(AppContext.BaseDirectory, "data", "sales-invoice-requests");
            Directory.CreateDirectory(directory);
            var dbKey = Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(input.Database.ToUpperInvariant())))[..16];
            var file = Path.Combine(directory, dbKey + "-" + input.RequestId.ToString("N") + ".json");
            var hash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(input)));
            void Save(Receipt receipt)
            {
                var temporary = file + ".tmp";
                System.IO.File.WriteAllText(temporary, JsonSerializer.Serialize(receipt));
                System.IO.File.Move(temporary, file, true);
            }
            Receipt? previous = System.IO.File.Exists(file) ? JsonSerializer.Deserialize<Receipt>(System.IO.File.ReadAllText(file)) : null;
            if (previous is not null)
            {
                if (previous.Hash != hash) return Conflict(new { error = "Cette demande a déjà été utilisée avec un autre contenu." });
                if (previous.Result is not null) return Ok(previous.Result);
                if (previous.Stage is "creating" or "settling")
                    return Conflict(new { uncertain = true, piece = previous.Piece, error = "Envoi précédent interrompu : vérifiez Sage. Aucun nouvel envoi automatique. Demande " + input.RequestId });
            }

            BSCIALApplication100cClass? app = null;
            var inFlight = false;
            try
            {
                app = factory.Open();
                if (!string.Equals(app.CompanyDatabaseName, input.Database, StringComparison.OrdinalIgnoreCase))
                    return Conflict(new { error = "La connexion Sage a changé de base. Aucun document créé." });
                var cpta = app.CptaApplication;
                if (!cpta.FactoryClient.ExistNumero(input.ClientCode)) return BadRequest(new { error = "Client Sage introuvable." });
                var client = (IBOClient3)cpta.FactoryClient.ReadNumero(input.ClientCode);
                if (client.CT_Sommeil) return BadRequest(new { error = "Ce client Sage est en sommeil." });

                var settlements = Flatten(input.Payments, input.SoldAt);
                var resolved = ResolveModes(cpta, settlements, out var modeError);
                if (modeError is not null) return BadRequest(new { error = modeError });

                var order = IsOrder(input);
                var nativeType = order ? DocumentType.DocumentTypeVenteCommande : DocumentType.DocumentTypeVenteFacture;
                IBODocumentVente3 invoice;
                var totalHt = previous?.TotalHt ?? 0m;
                var totalTtc = previous?.TotalTtc ?? 0m;
                var piece = previous?.Piece;
                if (piece is null)
                {
                    var seller = cpta.FactoryCollaborateur.List.Cast<IBOCollaborateur>()
                        .FirstOrDefault(c => string.Equals(c.Matricule, input.SellerCode, StringComparison.OrdinalIgnoreCase) || string.Equals((c.Nom.Trim() + " " + c.Prenom.Trim()).Trim(), input.SellerCode, StringComparison.OrdinalIgnoreCase));
                    if (seller is null) return BadRequest(new { error = "Vendeur Sage introuvable." });
                    var depots = app.FactoryDepot.List.Cast<IBODepot3>().ToList();
                    var process = app.CreateProcess_Document(nativeType);
                    process.Transactional = true;
                    var document = (IBODocumentVente3)process.Document;
                    document.SetDefaultClient(client);
                    // Date de la vente, pas de l'envoi : une vente hors ligne reste sur son jour de caisse.
                    document.DO_Date = input.SoldAt.Date;
                    document.Collaborateur = seller;
                    var firstDepot = depots.FirstOrDefault(d => string.Equals(d.DE_Code.Trim(), input.Lines[0].DepotCode.Trim(), StringComparison.OrdinalIgnoreCase)
                        || string.Equals(d.DE_Intitule.Trim(), input.Lines[0].DepotCode.Trim(), StringComparison.OrdinalIgnoreCase));
                    if (firstDepot is not null)
                    {
                        // Sage écrit le numéro de la pièce dans le compteur de la souche : une souche incohérente avec le dépôt
                        // décale toute la numérotation suivante. Un dépôt sans souche déclarée est donc refusé.
                        if (SoucheFor(firstDepot) is not { } souche)
                            return BadRequest(new { error = "Aucune souche configurée pour le dépôt " + firstDepot.DE_Code.Trim() + " (Checkout:SoucheByDepot)." });
                        // Dans cet ordre : la souche d'abord, sinon Sage garde le numéro de la souche par défaut du compte.
                        document.DO_Souche = souche;
                        document.DepotStockage = firstDepot;
                    }
                    if (!string.IsNullOrWhiteSpace(input.Note)) document.DO_Ref = Clip(input.Note, 17);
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
                        var messages = string.Join(" | ", process.Errors.Cast<IFailInfo>().Select(e => e.Text));
                        // Motif distinct : la vente est déjà encaissée, une personne corrige le stock puis relance avec le même identifiant.
                        var reason = messages.Contains("stock", StringComparison.OrdinalIgnoreCase) ? "stock" : "refus";
                        return BadRequest(new { uncertain = false, reason, error = "Sage refuse la facture : " + messages });
                    }
                    Save(new(hash, "creating", null, 0, 0, [], null));
                    inFlight = true;
                    process.Process();
                    invoice = (IBODocumentVente3)process.DocumentResult;
                    piece = invoice.DO_Piece?.Trim();
                    if (string.IsNullOrWhiteSpace(piece)) throw new InvalidOperationException("Sage n'a pas renvoyé le numéro de pièce.");
                    totalHt = (decimal)invoice.DO_TotalHTNet;
                    totalTtc = (decimal)invoice.DO_TotalTTC;
                    Save(new(hash, "created", piece, totalHt, totalTtc, [], null));
                    inFlight = false;
                }
                else invoice = app.FactoryDocumentVente.ReadPiece(nativeType, piece);

                // Encaissé supérieur à la facture : le surplus n'a pas de place dans Sage. On n'impute rien, une personne tranche.
                var paid = settlements.Sum(s => s.Amount);
                var gap = Math.Round(totalTtc - paid, 2);
                var settled = (previous?.Settled ?? []).ToList();
                if (gap < 0)
                {
                    var review = new SalesInvoiceResult(input.RequestId, input.Database, piece, input.Lines.Count, totalHt, totalTtc, 0, gap, true, []);
                    Save(new(hash, "done", piece, totalHt, totalTtc, [], review));
                    return Ok(review);
                }

                var client2 = (IBOTiersPart3)client;
                foreach (var settlement in settlements.Skip(settled.Count))
                {
                    var (mode, journal) = resolved[settlement.Mode];
                    if (order)
                    {
                        // Sage refuse d'imputer un règlement sur une commande : l'acompte passe par l'objet dédié du document.
                        Save(new(hash, "settling", piece, totalHt, totalTtc, settled, null));
                        inFlight = true;
                        var acompte = (IBODocumentAcompte3)invoice.FactoryDocumentAcompte.Create();
                        acompte.DR_Date = settlement.Date;
                        acompte.Reglement = mode;
                        acompte.DR_Montant = (double)settlement.Amount;
                        acompte.DR_Libelle = Clip("Acompte caisse " + input.Note, 35);
                        acompte.WriteDefault();
                        var acomptePiece = acompte.HasDocumentReglement ? acompte.DocumentReglement.RG_Piece?.Trim() ?? "" : "";
                        settled.Add(new(acomptePiece, settlement.Mode, settlement.Date, settlement.Amount));
                        Save(new(hash, "created", piece, totalHt, totalTtc, settled, null));
                        inFlight = false;
                        continue;
                    }
                    // Le processus impute un règlement déjà enregistré : à partir d'ici, une relance pourrait créer un double.
                    Save(new(hash, "settling", piece, totalHt, totalTtc, settled, null));
                    inFlight = true;
                    var settlementPiece = RegisterSettlement(app, invoice, client2, settlement, mode, journal, input.Note);
                    settled.Add(new(settlementPiece, settlement.Mode, settlement.Date, settlement.Amount));
                    Save(new(hash, "created", piece, totalHt, totalTtc, settled, null));
                    inFlight = false;
                }
                // Sur une commande, le reste à payer est normal ; sur une facture, c'est un écart à contrôler.
                var result = new SalesInvoiceResult(input.RequestId, input.Database, piece, input.Lines.Count, totalHt, totalTtc, paid, gap, !order && gap != 0, settled);
                Save(new(hash, "done", piece, totalHt, totalTtc, settled, result));
                return Ok(result);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Facture de caisse {RequestId}, résultat incertain={Uncertain}", input.RequestId, inFlight);
                return StatusCode(inFlight ? 409 : 400, new {
                    uncertain = inFlight,
                    error = inFlight ? "Envoi interrompu : vérifiez Sage avant toute nouvelle création. Demande " + input.RequestId + ". Détail : " + ex.Message
                        : "Création refusée : " + ex.Message
                });
            }
            finally { if (app is not null) factory.Close(app); }
        }
    }

    /// <summary>Solde d'une commande : transformation native en facture à la date de la vente, puis règlement du reste. Les acomptes suivent la facture.</summary>
    [HttpPost("from-order")]
    public IActionResult CreateFromOrder([FromBody] SalesBalanceInput input)
    {
        if (!Local()) return StatusCode(403);
        if (!RealProvider()) return StatusCode(503, new { error = "Aucune création de vente en mode simulé." });
        if (input.RequestId == Guid.Empty || string.IsNullOrWhiteSpace(input.OrderPiece) || input.Payments is null || input.Payments.Count > 8)
            return BadRequest(new { error = "Commande et règlements valides sont obligatoires." });
        if (input.SoldAt == default || input.SoldAt.Date > DateTime.Today || input.SoldAt.Date < DateTime.Today.AddDays(-60))
            return BadRequest(new { error = "Date de vente absente ou hors de la période acceptée (60 jours)." });
        var invalid = ValidatePayments(input.Payments, input.SoldAt);
        if (invalid is not null) return BadRequest(new { error = invalid });

        lock (Gate)
        {
            if (!string.Equals(input.Database, database.ActiveDatabaseName, StringComparison.OrdinalIgnoreCase))
                return Conflict(new { error = "La base du connecteur ne correspond pas à la base demandée." });
            var directory = Path.Combine(AppContext.BaseDirectory, "data", "sales-invoice-requests");
            Directory.CreateDirectory(directory);
            var dbKey = Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(input.Database.ToUpperInvariant())))[..16];
            var file = Path.Combine(directory, dbKey + "-" + input.RequestId.ToString("N") + ".json");
            var hash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(input)));
            void Save(Receipt receipt)
            {
                var temporary = file + ".tmp";
                System.IO.File.WriteAllText(temporary, JsonSerializer.Serialize(receipt));
                System.IO.File.Move(temporary, file, true);
            }
            Receipt? previous = System.IO.File.Exists(file) ? JsonSerializer.Deserialize<Receipt>(System.IO.File.ReadAllText(file)) : null;
            if (previous is not null)
            {
                if (previous.Hash != hash) return Conflict(new { error = "Cette demande a déjà été utilisée avec un autre contenu." });
                if (previous.Result is not null) return Ok(previous.Result);
                if (previous.Stage is "creating" or "settling")
                    return Conflict(new { uncertain = true, piece = previous.Piece, error = "Envoi précédent interrompu : vérifiez Sage. Aucun nouvel envoi automatique. Demande " + input.RequestId });
            }

            BSCIALApplication100cClass? app = null;
            var inFlight = false;
            try
            {
                app = factory.Open();
                if (!string.Equals(app.CompanyDatabaseName, input.Database, StringComparison.OrdinalIgnoreCase))
                    return Conflict(new { error = "La connexion Sage a changé de base. Aucun document créé." });
                var settlements = Flatten(input.Payments, input.SoldAt);
                var resolved = ResolveModes(app.CptaApplication, settlements, out var modeError);
                if (modeError is not null) return BadRequest(new { error = modeError });
                var paid = settlements.Sum(s => s.Amount);
                var piece = previous?.Piece;
                var totalHt = previous?.TotalHt ?? 0m;
                var totalTtc = previous?.TotalTtc ?? 0m;
                IBODocumentVente3 invoice;
                if (piece is null)
                {
                    var orders = app.FactoryDocumentVente;
                    if (!orders.ExistPiece(DocumentType.DocumentTypeVenteCommande, input.OrderPiece))
                        return BadRequest(new { uncertain = false, reason = "order", error = "Commande Sage introuvable : " + input.OrderPiece });
                    var order = orders.ReadPiece(DocumentType.DocumentTypeVenteCommande, input.OrderPiece);
                    var deposits = ((IEnumerable)order.FactoryDocumentAcompte.List).Cast<IBODocumentAcompte3>().Sum(a => (decimal)a.DR_Montant);
                    var expected = Math.Round((decimal)order.DO_TotalTTC - deposits, 2);
                    // Écart avant transformation : la commande reste intacte, une personne tranche.
                    if (expected != paid)
                        return BadRequest(new { uncertain = false, reason = "gap", expected, error = "Le solde attendu par Sage est " + expected + " F, le montant encaissé est " + paid + " F." });
                    // Sage ne refuse pas un stock insuffisant ici : il facture ce qu'il peut et laisse le reste en commande.
                    var shortage = StockShortage(order);
                    if (shortage is not null)
                        return BadRequest(new { uncertain = false, reason = "stock", error = "Stock insuffisant pour facturer la commande : " + shortage });
                    if (order.DO_Statut != DocumentStatutType.DocumentStatutTypeAPrepare)
                    {
                        order.DO_Statut = DocumentStatutType.DocumentStatutTypeAPrepare;
                        order.Write();
                    }
                    var orderTotal = (decimal)order.DO_TotalTTC;
                    Save(new(hash, "creating", null, 0, 0, [], null));
                    inFlight = true;
                    // Facture de destination créée d'avance : sinon Sage numérote avec la souche par défaut du compte, pas celle de la commande.
                    var destination = app.FactoryDocumentVente.CreateType(DocumentType.DocumentTypeVenteFacture);
                    destination.SetDefaultClient(order.Client);
                    destination.DO_Date = input.SoldAt.Date;
                    destination.DO_Souche = order.DO_Souche;
                    destination.DepotStockage = order.DepotStockage;
                    destination.Collaborateur = order.Collaborateur;
                    destination.DO_Ref = order.DO_Ref;
                    destination.WriteDefault();
                    var transformer = app.Transformation.Vente.CreateProcess_Facturer();
                    transformer.DO_Date = input.SoldAt.Date;
                    transformer.AddDocument((IBODocument3)order);
                    transformer.AddDocumentDestination((IBODocument3)destination);
                    if (!transformer.CanProcess)
                    {
                        var messages = string.Join(" | ", transformer.Errors.Cast<IFailInfo>().Select(e => e.Text));
                        destination.Remove();
                        System.IO.File.Delete(file);
                        inFlight = false;
                        return BadRequest(new { uncertain = false, reason = RefusalReason(messages), error = "Sage refuse la facture : " + messages });
                    }
                    transformer.Process();
                    invoice = transformer.ListDocumentsResult.Cast<IBODocumentVente3>().First();
                    piece = invoice.DO_Piece?.Trim();
                    if (string.IsNullOrWhiteSpace(piece)) throw new InvalidOperationException("Sage n'a pas renvoyé le numéro de pièce.");
                    totalHt = (decimal)invoice.DO_TotalHTNet;
                    totalTtc = (decimal)invoice.DO_TotalTTC;
                    Save(new(hash, "created", piece, totalHt, totalTtc, [], null));
                    inFlight = false;
                    // Facture différente de la commande : on n'impute rien, une personne tranche.
                    if (Math.Abs(totalTtc - orderTotal) >= 1)
                    {
                        var review = new SalesInvoiceResult(input.RequestId, input.Database, piece, invoice.FactoryDocumentLigne.List.Count, totalHt, totalTtc, 0, totalTtc - orderTotal, true, []);
                        Save(new(hash, "done", piece, totalHt, totalTtc, [], review));
                        return Ok(review);
                    }
                }
                else invoice = app.FactoryDocumentVente.ReadPiece(DocumentType.DocumentTypeVenteFacture, piece);

                var settled = (previous?.Settled ?? []).ToList();
                var client = (IBOTiersPart3)invoice.Client;
                foreach (var settlement in settlements.Skip(settled.Count))
                {
                    var (mode, journal) = resolved[settlement.Mode];
                    Save(new(hash, "settling", piece, totalHt, totalTtc, settled, null));
                    inFlight = true;
                    invoice.Refresh();
                    var settlementPiece = RegisterSettlement(app, invoice, client, settlement, mode, journal, input.Note);
                    settled.Add(new(settlementPiece, settlement.Mode, settlement.Date, settlement.Amount));
                    Save(new(hash, "created", piece, totalHt, totalTtc, settled, null));
                    inFlight = false;
                }
                var result = new SalesInvoiceResult(input.RequestId, input.Database, piece, invoice.FactoryDocumentLigne.List.Count, totalHt, totalTtc, paid, 0, false, settled);
                Save(new(hash, "done", piece, totalHt, totalTtc, settled, result));
                return Ok(result);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Solde de commande {RequestId}, résultat incertain={Uncertain}", input.RequestId, inFlight);
                return StatusCode(inFlight ? 409 : 400, new {
                    uncertain = inFlight,
                    reason = RefusalReason(ex.Message),
                    error = inFlight ? "Envoi interrompu : vérifiez Sage avant toute nouvelle création. Demande " + input.RequestId + ". Détail : " + ex.Message
                        : "Création refusée : " + ex.Message
                });
            }
            finally { if (app is not null) factory.Close(app); }
        }
    }

    // Souche de chaque dépôt, modifiable par Checkout:SoucheByDepot:<code>. Dépôt absent : souche par défaut de Sage.
    private short? SoucheFor(IBODepot3 depot)
    {
        var code = depot.DE_Code.Trim();
        if (short.TryParse(config["Checkout:SoucheByDepot:" + code], out var configured)) return configured;
        return code.ToUpperInvariant() switch { "MGT" => 3, "NO" => 2, _ => null };
    }

    // Compare le stock réel de chaque dépôt aux quantités de la commande. Retourne le premier manque, ou null.
    private static string? StockShortage(IBODocumentVente3 order)
    {
        var needs = ((IEnumerable)order.FactoryDocumentLigne.List).Cast<IBODocumentVenteLigne3>()
            .Where(l => l.Article is not null && l.Article.AR_SuiviStock != SuiviStockType.SuiviStockTypeAucun && l.Depot is not null)
            .GroupBy(l => (Article: l.Article.AR_Ref, Depot: l.Depot.DE_Code));
        foreach (var need in needs)
        {
            var first = need.First();
            var wanted = need.Sum(l => l.DL_Qte);
            var stock = first.Article.FactoryArticleDepot.ExistDepot(first.Depot) ? first.Article.FactoryArticleDepot.ReadDepot(first.Depot).StockReel() : 0d;
            if (stock < wanted) return need.Key.Article + " : " + stock + " en stock, " + wanted + " à facturer.";
        }
        return null;
    }

    // Échéances avec le reste dû, d'après les règlements déjà rattachés dans Sage (acomptes compris).
    private static IEnumerable<(IBODocumentEcheance3 Item, decimal Open)> OpenInstallments(IBODocumentVente3 invoice)
    {
        foreach (var item in ((IEnumerable)invoice.FactoryDocumentEcheance.List).Cast<IBODocumentEcheance3>())
        {
            var due = (decimal)(item.DR_Montant != 0 ? item.DR_Montant : item.DR_MontantCalcule);
            var used = ((IEnumerable)item.FactoryDocumentReglementEcheance.List).Cast<IBODocumentReglementEcheance>().Sum(r => (decimal)r.RC_Montant);
            if (due - used > 0) yield return (item, due - used);
        }
    }
}
