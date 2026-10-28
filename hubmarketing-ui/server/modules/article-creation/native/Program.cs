using System.Globalization;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Objets100cLib;

internal static class Program
{
    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, PropertyNameCaseInsensitive = true };
    private static readonly string[] Databases = ["HOUSE_TEST", "HOUSE"];
    private static string ReceiptRoot => Environment.GetEnvironmentVariable("HOUSE_ARTICLE_RECEIPTS_DIR") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "HouseInsight", "offline-cache", "article-creation", "receipts");
    // Avancement réel lu par le serveur sur stderr : « PROGRESS<TAB>pourcentage<TAB>libellé » (jauge du navigateur).
    private static void Report(int percent, string label) { Console.Error.WriteLine("PROGRESS\t" + Math.Clamp(percent, 0, 100) + "\t" + label.Replace('\t', ' ').Replace('\n', ' ').Replace('\r', ' ')); Console.Error.Flush(); }
    private static int Span(int from, int to, int done, int total) => total <= 0 ? to : from + (to - from) * done / total;
    [STAThread]
    private static int Main()
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        object output;
        try
        {
            var input = JsonSerializer.Deserialize<Input>(Console.In.ReadToEnd(), Json) ?? throw new InvalidOperationException("Demande vide.");
            input.Database = input.Database.Trim().ToUpperInvariant();
            input.SupplierCtNum = Clean(input.SupplierCtNum).ToUpperInvariant();
            foreach (var line in input.Lines) { line.SupplierRef = Clean(line.SupplierRef).ToUpperInvariant(); line.FamilyCode = Clean(line.FamilyCode).ToUpperInvariant(); }
            if (!Databases.Contains(input.Database)) throw new InvalidOperationException("Base non autorisée.");
            if (input.Operation == "receipt") output = ReadReceipt(input);
            else if (input.Operation == "receipt-order" || input.Operation == "receipt-stock-entry")
            {
                var file = input.Operation == "receipt-order" ? OrderReceiptPath(input) : OrderReceiptPath(input, "stock-entry-");
                output = File.Exists(file) ? JsonSerializer.Deserialize<OrderReceipt>(File.ReadAllText(file), Json)! : new { ok = false, database = input.Database, requestId = input.RequestId, notFound = true, error = "Aucun reçu Sage trouvé pour ce bon de commande." };
            }
            else
            {
                using var gate = new Mutex(false, "Global\\HouseArticleCreation_" + input.Database);
                bool acquired;
                try { acquired = gate.WaitOne(TimeSpan.FromMinutes(2)); } catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) throw new InvalidOperationException("Une opération Sage est déjà en cours sur cette base.");
                try { output = Run(input); } finally { gate.ReleaseMutex(); }
            }
        }
        catch (Exception e) { output = new { ok = false, error = e.Message, uncertain = false }; }
        Console.WriteLine(JsonSerializer.Serialize(output, Json));
        return 0;
    }
    private static string ResolveConfig()
    {
        var configured = Environment.GetEnvironmentVariable("HOUSE_ARTICLE_SAGE_CONFIG");
        if (!string.IsNullOrWhiteSpace(configured))
        {
            if (!File.Exists(configured)) throw new InvalidOperationException("Configuration définie par HOUSE_ARTICLE_SAGE_CONFIG introuvable.");
            return configured;
        }
        var active = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var process in Process.GetProcessesByName("SageStockApi"))
        {
            using (process)
            {
                try
                {
                    var exe = process.MainModule?.FileName;
                    if (exe is null) continue;
                    var file = Path.Combine(Path.GetDirectoryName(exe)!, "appsettings.json");
                    if (File.Exists(file)) active.Add(file);
                }
                catch (System.ComponentModel.Win32Exception) { }
                catch (InvalidOperationException) { }
            }
        }
        if (active.Count == 1) return active.Single();
        if (active.Count > 1) throw new InvalidOperationException("Plusieurs connecteurs Sage actifs : définir HOUSE_ARTICLE_SAGE_CONFIG pour choisir explicitement la configuration.");
        string[] known = [@"C:\Users\amat.arnaud\Documents\H-FLOW\SageStockApi\bin\x86\Release\net8.0\appsettings.json", @"C:\Services\SageStockApi\appsettings.json"];
        var existing = known.Where(File.Exists).ToArray();
        if (existing.Length == 1) return existing[0];
        throw new InvalidOperationException("Configuration native Sage non identifiée : définir HOUSE_ARTICLE_SAGE_CONFIG sur le serveur.");
    }
    private static object Run(Input input)
    {
        var configPath = ResolveConfig();
        using var config = JsonDocument.Parse(File.ReadAllText(configPath));
        var sage = config.RootElement.GetProperty("Sage");
        string Setting(string key) => sage.TryGetProperty(key, out var v) ? v.ToString() : "";
        if (!new[] { "Hybrid", "ObjetMetier" }.Contains(Setting("Provider"), StringComparer.OrdinalIgnoreCase)) throw new InvalidOperationException("Le fournisseur Sage doit être natif, pas simulé.");
        if (string.IsNullOrWhiteSpace(Setting("CompanyServer")) || string.IsNullOrWhiteSpace(Setting("UserName"))) throw new InvalidOperationException("Configuration de connexion Sage incomplète.");
        var app = new BSCIALApplication100cClass { CompanyServer = Setting("CompanyServer"), CompanyDatabaseName = input.Database };
        app.Loggable.UserName = Setting("UserName");
        if (!bool.TryParse(Setting("UseWindowsAuth"), out var windows) || !windows) app.Loggable.UserPwd = Setting("UserPwd");
        try
        {
            Report(3, "Connexion à Sage " + input.Database + "…");
            app.Open();
            Report(12, "Base " + input.Database + " ouverte");
            if (!string.Equals(app.CompanyDatabaseName, input.Database, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("La connexion Sage ne correspond pas à la base demandée.");
            return input.Operation switch
            {
                "bootstrap" => Bootstrap(app, input.Database),
                "prepare" => Prepare(app, input),
                "execute" => Execute(app, input),
                "verify" => Verify(app, input),
                "rollback-test" => RollbackTest(app, input),
                "order" => Order(app, input),
                "order-remove-test" => OrderRemoveTest(app, input),
                "stock-entry" => StockEntry(app, input),
                "stock-entry-remove-test" => StockEntryRemoveTest(app, input),
                _ => throw new InvalidOperationException("Opération non autorisée.")
            };
        }
        finally { try { if (app.IsOpen) app.Close(); } finally { Marshal.FinalReleaseComObject(app); } }
    }
    private static string Clean(string? value) => (value ?? "").Trim();
    // Informations libres autorisées (nom Sage exact → longueur maximale ; 0 = valeur numérique). Stocks Normandie et Magenta exclus.
    private static readonly Dictionary<string, int> Libres = new(StringComparer.Ordinal)
    {
        ["DOUANE"] = 10, ["TAXE"] = 10, ["UNITE PAR COLIS"] = 10, ["NB COLIS "] = 69, ["CBM"] = 0,
        ["Longueur"] = 69, ["Profondeur Largeur"] = 69, ["Hauteur"] = 69, ["Temps de montage"] = 69, ["Coloris"] = 69,
    };
    private static object LibreValue(string name, string value) => Libres[name] == 0 ? double.Parse(value, NumberStyles.Float, CultureInfo.InvariantCulture) : value;
    private static bool SameLibre(string name, string expected, object? actual) => Libres[name] == 0
        ? Math.Abs(Convert.ToDouble(actual ?? 0, CultureInfo.InvariantCulture) - double.Parse(expected, NumberStyles.Float, CultureInfo.InvariantCulture)) < 0.000001
        : Clean(Convert.ToString(actual, CultureInfo.InvariantCulture)) == Clean(expected);
    private static long NextRef(IBSCIALApplication3 app, int from = 15, int to = 80)
    {
        long maximum = 0;
        var list = app.FactoryArticle.List;
        int total = list.Count, done = 0;
        foreach (IBOArticle3 article in list)
        {
            if (long.TryParse(article.AR_Ref, NumberStyles.None, CultureInfo.InvariantCulture, out var n)) maximum = Math.Max(maximum, n);
            if (++done % 250 == 0) Report(Span(from, to, done, total), "Lecture des références article " + done + "/" + total);
        }
        return checked(maximum + 1);
    }
    private static object Bootstrap(IBSCIALApplication3 app, string database) => new
    {
        ok = true, database, nativeVersion = 1, nextArRef = NextRef(app).ToString(CultureInfo.InvariantCulture),
        fournisseurs = app.CptaApplication.FactoryFournisseur.List.Cast<IBOFournisseur3>().Select(x => new { code = Clean(x.CT_Num), label = Clean(x.CT_Intitule), currency = Clean(x.Devise?.D_CodeISO) }).Where(x => x.code.Length > 0).OrderBy(x => x.code).ToArray(),
        familles = app.FactoryFamille.List.Cast<IBOFamille3>().Where(x => app.FactoryFamille.ExistCode(FamilleType.FamilleTypeDetail, x.FA_CodeFamille)).Select(x => new { code = Clean(x.FA_CodeFamille), label = Clean(x.FA_Intitule) }).OrderBy(x => x.code).ToArray(),
        devises = app.CptaApplication.FactoryDevise.List.Cast<IBPDevise2>().Select(x => new { code = Clean(x.D_CodeISO), label = Clean(x.D_Intitule) }).Where(x => x.code.Length > 0).DistinctBy(x => x.code).OrderBy(x => x.code).ToArray()
    };
    private static IBOFournisseur3 Supplier(IBSCIALApplication3 app, Input input)
    {
        var code = Clean(input.SupplierCtNum);
        if (code.Length == 0 || !app.CptaApplication.FactoryFournisseur.ExistNumero(code)) throw new InvalidOperationException("Fournisseur Sage introuvable.");
        return app.CptaApplication.FactoryFournisseur.ReadNumero(code);
    }
    private static IBPDevise2 Currency(IBSCIALApplication3 app, Input input)
    {
        var code = Clean(input.DeviseCode).ToUpperInvariant();
        if (code.Length == 0 || !app.CptaApplication.FactoryDevise.ExistCodeISO(code)) throw new InvalidOperationException("Devise Sage introuvable.");
        return app.CptaApplication.FactoryDevise.ReadCodeISO(code);
    }
    private static Dictionary<string, IBOArticleTarifFournisseur3> Tariffs(IBOFournisseur3 supplier) => supplier.FactoryFournisseurTarif.List.Cast<IBOArticleTarifFournisseur3>().GroupBy(t => Clean(t.Reference), StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
    private static void Validate(IBSCIALApplication3 app, Input input, int from = 12, int to = 25)
    {
        if (Clean(input.DeviseCode).ToUpperInvariant() != "USD") throw new InvalidOperationException("Ce module utilise les tarifs fournisseurs USD.");
        if (input.Lines is null || input.Lines.Count is < 1 or > 200) throw new InvalidOperationException("Entre 1 et 200 articles sont requis.");
        var refs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var codes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var checkedLines = 0;
        foreach (var line in input.Lines)
        {
            Report(Span(from, to, checkedLines++, input.Lines.Count), "Contrôle des fiches " + checkedLines + "/" + input.Lines.Count + " : " + Clean(line.SupplierRef));
            if (!refs.Add(Clean(line.SupplierRef)) || Clean(line.SupplierRef).Length == 0) throw new InvalidOperationException("Référence fournisseur vide ou en double.");
            if (Clean(line.SupplierRef).Length > 18) throw new InvalidOperationException("Référence fournisseur : 18 caractères maximum.");
            if (Clean(line.Designation).Length == 0 || line.Quantity <= 0 || line.PriceDev < 0) throw new InvalidOperationException("Désignation, quantité positive et prix positif ou nul obligatoires.");
            if (Clean(line.FamilyCode).Length == 0 || !app.FactoryFamille.ExistCode(FamilleType.FamilleTypeDetail, line.FamilyCode)) throw new InvalidOperationException("Famille Sage introuvable : " + line.FamilyCode);
            if (Clean(line.Barcode).Length > 0 && !codes.Add(Clean(line.Barcode))) throw new InvalidOperationException("Code-barres en double dans la demande.");
            if (line.Catalogue.Count > 0) _ = ResolveCatalogue(app, line.Catalogue);
            foreach (var (name, value) in line.InfosLibres)
            {
                if (!Libres.TryGetValue(name, out var max)) throw new InvalidOperationException("Information libre non autorisée : " + name.Trim());
                if (max == 0 ? !double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var n) || n < 0 : value.Length > max) throw new InvalidOperationException("Information libre invalide : " + name.Trim());
            }
        }
        _ = Supplier(app, input); _ = Currency(app, input);
    }
    private static IBOArticle3? BarcodeOwner(IBSCIALApplication3 app, string? barcode)
    {
        if (Clean(barcode).Length == 0) return null;
        try { return app.FactoryArticle.ReadCodeBarre(barcode); } catch (COMException) { return null; }
    }
    private static object Prepare(IBSCIALApplication3 app, Input input)
    {
        Validate(app, input);
        Report(27, "Lecture des tarifs du fournisseur " + input.SupplierCtNum);
        var tariffs = Tariffs(Supplier(app, input));
        var next = NextRef(app, 30, 65);
        var prepared = new List<object>();
        // Requested references (draft numbering of the chosen base) are kept when free; others get max+1.
        var reserved = new HashSet<string>(input.Lines.Select(l => Clean(l.ArticleRef).ToUpperInvariant()).Where(r => r.Length > 0), StringComparer.OrdinalIgnoreCase);
        var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var preparedCount = 0;
        foreach (var line in input.Lines)
        {
            Report(Span(65, 99, preparedCount++, input.Lines.Count), "Vérification " + preparedCount + "/" + input.Lines.Count + " : " + Clean(line.SupplierRef));
            var supplierRef = Clean(line.SupplierRef);
            var existing = tariffs.GetValueOrDefault(supplierRef)?.Article;
            var barcodeOwner = BarcodeOwner(app, line.Barcode);
            var conflict = existing is not null ? "Référence fournisseur déjà liée à un article Sage." : barcodeOwner is not null ? "Code-barres déjà utilisé dans Sage." : "";
            var wanted = Clean(line.ArticleRef).ToUpperInvariant();
            string articleRef;
            if (existing is not null) articleRef = Clean(existing.AR_Ref);
            else if (barcodeOwner is not null) articleRef = Clean(barcodeOwner.AR_Ref);
            else if (wanted.Length is > 0 and <= 18 && !taken.Contains(wanted) && !app.FactoryArticle.ExistReference(wanted)) articleRef = wanted;
            else
            {
                while (reserved.Contains(next.ToString(CultureInfo.InvariantCulture)) || taken.Contains(next.ToString(CultureInfo.InvariantCulture)) || app.FactoryArticle.ExistReference(next.ToString(CultureInfo.InvariantCulture))) next = checked(next + 1);
                articleRef = (next++).ToString(CultureInfo.InvariantCulture);
            }
            taken.Add(articleRef);
            prepared.Add(new { line.Id, supplierRef, line.Designation, line.FamilyCode, line.Barcode, line.PriceDev, line.Quantity, articleRef, isNew = conflict.Length == 0, conflict });
        }
        return new { ok = true, database = input.Database, lines = prepared };
    }
    private static string ReceiptPath(Input input)
    {
        if (!Guid.TryParse(input.RequestId, out var id)) throw new InvalidOperationException("Identifiant de demande invalide.");
        Directory.CreateDirectory(ReceiptRoot);
        return Path.Combine(ReceiptRoot, input.Database + "-" + id.ToString("N") + ".json");
    }
    private static void Save(string file, Receipt receipt)
    {
        var temp = file + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(receipt, Json));
        File.Move(temp, file, true);
    }
    private static object ReadReceipt(Input input)
    {
        var file = ReceiptPath(input);
        if (!File.Exists(file)) return new { ok = false, database = input.Database, requestId = input.RequestId, notFound = true, error = "Aucun reçu Sage trouvé pour cette demande." };
        return JsonSerializer.Deserialize<Receipt>(File.ReadAllText(file), Json)!;
    }
    private static object Execute(IBSCIALApplication3 app, Input input)
    {
        var file = ReceiptPath(input);
        var hash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(input, Json)));
        if (File.Exists(file))
        {
            var previous = JsonSerializer.Deserialize<Receipt>(File.ReadAllText(file), Json)!;
            if (previous.Hash != hash) throw new InvalidOperationException("Cette demande a déjà été utilisée avec un contenu différent.");
            return previous;
        }
        Validate(app, input, 12, 20);
        var supplier = Supplier(app, input);
        var devise = Currency(app, input);
        Report(22, "Lecture des tarifs du fournisseur " + input.SupplierCtNum);
        var tariffs = Tariffs(supplier);
        var reserved = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in input.Lines)
        {
            if (Clean(line.ArticleRef).Length == 0 || !reserved.Add(Clean(line.ArticleRef)) || app.FactoryArticle.ExistReference(line.ArticleRef)) throw new InvalidOperationException("Une référence Sage est déjà utilisée. Recommencez la préparation.");
            if (tariffs.ContainsKey(Clean(line.SupplierRef))) throw new InvalidOperationException("Une référence fournisseur existe déjà. Aucun article existant ne sera modifié.");
            if (BarcodeOwner(app, line.Barcode) is not null) throw new InvalidOperationException("Un code-barres existe déjà. Recommencez la préparation.");
        }
        var receipt = new Receipt { Database = input.Database, RequestId = input.RequestId, Hash = hash, State = "processing", Uncertain = true, SupplierCtNum = input.SupplierCtNum, DeviseCode = input.DeviseCode };
        Save(file, receipt);
        var stage = "initialisation";
        try
        {
            var createdCount = 0;
            foreach (var line in input.Lines)
            {
                Report(Span(30, 99, createdCount++, input.Lines.Count), "Création de l’article " + createdCount + "/" + input.Lines.Count + " : " + line.ArticleRef);
                // Create() followed by Write(): never ReadReference()/update on a collision.
                var art = (IBOArticle3)app.FactoryArticle.Create();
                art.SetDefault();
                art.Famille = app.FactoryFamille.ReadCode(FamilleType.FamilleTypeDetail, line.FamilyCode);
                art.AR_Ref = line.ArticleRef;
                art.AR_Design = line.Designation;
                art.AR_SuiviStock = SuiviStockType.SuiviStockTypeCmup;
                if (Clean(line.Barcode).Length > 0) art.AR_CodeBarre = line.Barcode;
                // Fiche en « PV TTC » comme le catalogue existant (AR_PrixTTC) ; aucun prix de vente saisi. Publiée sur le site marchand (AR_Publie). Catalogue déduit de la famille.
                stage = "article.PrixTTC";
                art.AR_PrixTTC = true;
                stage = "article.Publie";
                art.AR_Publie = true;
                stage = "article.Catalogue";
                if (line.Catalogue.Count > 0) art.Catalogue = ResolveCatalogue(app, line.Catalogue);
                stage = "article.Write";
                art.Write();
                // Informations libres : renseignées sur la fiche enregistrée, puis seconde écriture (Sage refuse « Marqueur illégal » avant).
                if (line.InfosLibres.Count > 0)
                {
                    foreach (var (name, value) in line.InfosLibres)
                    {
                        stage = "article.InfoLibre " + name.Trim();
                        art.InfoLibre[name] = LibreValue(name, value);
                    }
                    stage = "article.InfoLibre.Write";
                    art.Write();
                }
                receipt.Lines.Add(new Created { Id = line.Id, ArticleRef = line.ArticleRef, SupplierRef = line.SupplierRef, Designation = line.Designation, FamilyCode = line.FamilyCode, Barcode = Clean(line.Barcode), PriceDev = line.PriceDev, ArticleCreated = true });
                Save(file, receipt);
                art = (IBOArticle3)app.FactoryArticle.ReadReference(line.ArticleRef);
                var tarif = (IBOArticleTarifFournisseur3)supplier.FactoryFournisseurTarif.Create();
                stage = "tarif.SetDefault"; tarif.SetDefault(); stage = "tarif.Fournisseur"; tarif.Fournisseur = supplier; stage = "tarif.Article"; tarif.Article = art; stage = "tarif.Reference"; tarif.Reference = line.SupplierRef;
                stage = "tarif.Devise"; tarif.Devise = devise; stage = "tarif.PrixDevise"; tarif.PrixDevise = (double)line.PriceDev;
                if (Clean(line.Barcode).Length > 0) tarif.AF_CodeBarre = line.Barcode;
                stage = "tarif.Write"; tarif.Write();
                receipt.Lines[^1].TariffCreated = true;
                Save(file, receipt);
                var read = ReadLine(app, supplier, line);
                if (!read.Verified) throw new InvalidOperationException("La relecture Sage ne correspond pas à la fiche demandée : " + line.ArticleRef);
                receipt.Lines[^1] = read;
                Save(file, receipt);
            }
            receipt.State = "completed"; receipt.Ok = true; receipt.Uncertain = false;
            receipt.Message = "Articles et tarifs fournisseurs créés et relus dans Sage. Aucune commande ni mouvement de stock créé.";
        }
        catch (Exception e) { receipt.State = "uncertain"; receipt.Error = stage + " : " + e.Message; receipt.Uncertain = true; }
        Save(file, receipt);
        return receipt;
    }
    private static Created ReadLine(IBSCIALApplication3 app, IBOFournisseur3 supplier, Line line)
    {
        var art = (IBOArticle3)app.FactoryArticle.ReadReference(line.ArticleRef);
        var tarif = Tariffs(supplier).GetValueOrDefault(Clean(line.SupplierRef));
        var same = tarif is not null && Clean(tarif.Article.AR_Ref) == Clean(line.ArticleRef) && Clean(tarif.Devise?.D_CodeISO).ToUpperInvariant() == "USD" && Math.Abs((decimal)tarif.PrixDevise - line.PriceDev) < 0.0001m && Clean(art.AR_Design) == Clean(line.Designation) && Clean(art.Famille.FA_CodeFamille) == Clean(line.FamilyCode) && (Clean(line.Barcode).Length == 0 || Clean(art.AR_CodeBarre) == Clean(line.Barcode))
            && line.InfosLibres.All(kv => SameLibre(kv.Key, kv.Value, art.InfoLibre[kv.Key]))
            && art.AR_PrixTTC && art.AR_Publie
            && (line.Catalogue.Count == 0 || CataloguePath(art.Catalogue).SequenceEqual(line.Catalogue.Select(Clean), StringComparer.OrdinalIgnoreCase));
        return new Created { Id = line.Id, ArticleRef = Clean(art.AR_Ref), SupplierRef = line.SupplierRef, Designation = Clean(art.AR_Design), FamilyCode = Clean(art.Famille.FA_CodeFamille), Barcode = Clean(art.AR_CodeBarre), PriceDev = tarif is null ? 0 : (decimal)tarif.PrixDevise, ArticleCreated = true, TariffCreated = tarif is not null, Verified = same };
    }
    private static object Verify(IBSCIALApplication3 app, Input input) => new { ok = true, database = input.Database, lines = input.Lines.Select(l => ReadLine(app, Supplier(app, input), l)).ToArray() };
    private static object RollbackTest(IBSCIALApplication3 app, Input input)
    {
        if (input.Database != "HOUSE_TEST") throw new InvalidOperationException("Nettoyage réservé à HOUSE_TEST.");
        var file = ReceiptPath(input);
        var receipt = JsonSerializer.Deserialize<Receipt>(File.ReadAllText(file), Json)!;
        if (receipt.Lines.Any(l => !l.SupplierRef.StartsWith("HI-TEST-", StringComparison.Ordinal) || !l.Designation.StartsWith("TEST MODULE ARTICLES", StringComparison.Ordinal))) throw new InvalidOperationException("Ce reçu ne correspond pas au test technique.");
        var supplier = Supplier(app, new Input { SupplierCtNum = receipt.SupplierCtNum });
        foreach (var line in receipt.Lines)
        {
            var tariff = Tariffs(supplier).GetValueOrDefault(line.SupplierRef);
            if (tariff is not null && Clean(tariff.Article.AR_Ref) != line.ArticleRef) throw new InvalidOperationException("Le tarif a changé ; nettoyage interrompu.");
            if (tariff is not null) tariff.Remove();
            if (app.FactoryArticle.ExistReference(line.ArticleRef)) ((IBOArticle3)app.FactoryArticle.ReadReference(line.ArticleRef)).Remove();
        }
        receipt.State = "test-removed"; Save(file, receipt);
        return new { ok = true, database = input.Database, removed = receipt.Lines.Count, absent = receipt.Lines.All(l => !app.FactoryArticle.ExistReference(l.ArticleRef)) };
    }
    // Catalogue désigné par ses intitulés, du niveau 1 au plus fin (MEUBLE > BUREAU) : lève l'ambiguïté des intitulés répétés.
    private static IBPProduit2 ResolveCatalogue(IBSCIALApplication3 app, List<string> path)
    {
        if (path.Count is < 1 or > 4) throw new InvalidOperationException("Catalogue : 1 à 4 niveaux.");
        IBPProduitFactory2 factory = app.FactoryProduit;
        IBPProduit2? node = null;
        for (var level = 0; level < path.Count; level++)
        {
            var name = Clean(path[level]);
            node = factory.List.Cast<IBPProduit2>().FirstOrDefault(p => string.Equals(Clean(p.CP_Intitule), name, StringComparison.OrdinalIgnoreCase) && CataloguePath(p).Count == level + 1)
                ?? throw new InvalidOperationException("Catalogue Sage introuvable : " + string.Join(" > ", path));
            factory = node.FactorySousCatalogue;
        }
        return node!;
    }
    private static List<string> CataloguePath(IBPProduit2? node)
    {
        var path = new List<string>();
        for (var guard = 0; node is not null && guard < 6; guard++)
        {
            path.Insert(0, Clean(node.CP_Intitule));
            try { node = node.CatalogueParent; } catch (COMException) { node = null; }
        }
        return path;
    }
    // Bon de commande d'achat (DO_Type 12) par le processus Objets Métiers : mêmes contrôles et numérotation que Sage.
    private static string OrderReceiptPath(Input input, string prefix = "order-")
    {
        if (!Guid.TryParse(input.RequestId, out var id)) throw new InvalidOperationException("Identifiant de demande invalide.");
        Directory.CreateDirectory(ReceiptRoot);
        return Path.Combine(ReceiptRoot, prefix + input.Database + "-" + id.ToString("N") + ".json");
    }
    // Ajout de quantité validé par la direction (page Magasin) : un mouvement d'entrée de stock (DocumentTypeStockMouvIn)
    // au dépôt, une ligne par article, sur le coloris choisi pour un article à gamme, valorisée au PU HT.
    // Même reçu que le bon de commande : une demande déjà traitée renvoie son reçu, jamais un second document.
    private static object StockEntry(IBSCIALApplication3 app, Input input)
    {
        var entry = input.StockEntry ?? throw new InvalidOperationException("Mouvement d'entrée vide.");
        var file = OrderReceiptPath(input, "stock-entry-");
        var hash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(input, Json)));
        if (File.Exists(file))
        {
            var previous = JsonSerializer.Deserialize<OrderReceipt>(File.ReadAllText(file), Json)!;
            if (previous.Hash != hash) throw new InvalidOperationException("Cette demande a déjà été utilisée avec un contenu différent.");
            return previous;
        }
        if (entry.Lines.Count is < 1 or > 200) throw new InvalidOperationException("Entre 1 et 200 lignes d'entrée de stock.");
        if (Clean(entry.Reference).Length > 17) throw new InvalidOperationException("Référence du mouvement : 17 caractères maximum.");
        if (!app.FactoryDepot.ExistIntitule(entry.DepotIntitule)) throw new InvalidOperationException("Dépôt Sage introuvable : " + entry.DepotIntitule);
        var depot = app.FactoryDepot.ReadIntitule(entry.DepotIntitule);
        // Contrôle complet avant d'écrire : article, coloris, quantité, PU HT.
        var resolved = new List<(IBOArticle3 Article, IBOArticleGammeEnum3? Enum, StockEntryLine Line)>();
        var done = 0;
        foreach (var line in entry.Lines)
        {
            Report(Span(12, 35, done++, entry.Lines.Count), "Contrôle des articles " + done + "/" + entry.Lines.Count);
            if (!app.FactoryArticle.ExistReference(line.ArticleRef)) throw new InvalidOperationException("Article Sage introuvable : " + line.ArticleRef);
            if (line.Quantity <= 0 || line.Price <= 0) throw new InvalidOperationException("Quantité et PU HT positifs obligatoires : " + line.ArticleRef);
            var article = app.FactoryArticle.ReadReference(line.ArticleRef);
            IBOArticleGammeEnum3? enumere = null;
            if (Clean(line.GammeLabel).Length > 0)
            {
                enumere = article.FactoryArticleGammeEnum1.List.Cast<IBOArticleGammeEnum3>()
                    .FirstOrDefault(e => string.Equals(Clean(e.EG_Enumere), Clean(line.GammeLabel), StringComparison.OrdinalIgnoreCase))
                    ?? throw new InvalidOperationException("Coloris introuvable pour " + line.ArticleRef + " : " + line.GammeLabel);
            }
            else if (article.FactoryArticleGammeEnum1.List.Count > 0) throw new InvalidOperationException("Coloris obligatoire pour l'article à gamme " + line.ArticleRef);
            resolved.Add((article, enumere, line));
        }
        var receipt = new OrderReceipt { Database = input.Database, RequestId = input.RequestId, Hash = hash, State = "processing", Uncertain = true };
        Save(file, receipt);
        var stage = "initialisation";
        try
        {
            stage = "document"; var process = app.CreateProcess_Document(DocumentType.DocumentTypeStockMouvIn);
            var doc = (IBODocumentStock3)process.Document;
            stage = "depot"; doc.DepotStockage = depot;
            if (Clean(entry.Reference).Length > 0) { stage = "reference"; doc.DO_Ref = Clean(entry.Reference); }
            var added = 0;
            foreach (var (article, enumere, line) in resolved)
            {
                Report(Span(35, 85, added++, resolved.Count), "Ligne " + added + "/" + resolved.Count + " : " + line.ArticleRef + (enumere is null ? "" : " " + Clean(enumere.EG_Enumere)));
                stage = "ligne " + line.ArticleRef;
                var item = (IBODocumentStockLigne3)(enumere is null ? process.AddArticle(article, (double)line.Quantity) : process.AddArticleMonoGamme(enumere, (double)line.Quantity));
                item.DL_PrixUnitaire = (double)line.Price;
            }
            stage = "controle"; Report(88, "Contrôle du mouvement par Sage");
            if (!process.CanProcess)
            {
                var errors = new List<string>();
                for (var i = 1; i <= process.Errors.Count; i++) errors.Add(process.Errors[i].Text);
                throw new InvalidOperationException(string.Join(" ; ", errors.DefaultIfEmpty("Sage refuse le mouvement d'entrée.")));
            }
            stage = "enregistrement"; Report(94, "Enregistrement du mouvement d'entrée"); process.Process();
            var result = (IBODocumentStock3)process.DocumentResult;
            receipt.Piece = Clean(result.DO_Piece);
            receipt.Lines = result.FactoryDocumentLigne.List.Cast<IBODocumentStockLigne3>().Count();
            receipt.State = "completed"; receipt.Ok = true; receipt.Uncertain = false;
            receipt.Message = "Mouvement d'entrée " + receipt.Piece + " créé dans Sage (" + receipt.Lines + " ligne(s)).";
        }
        catch (Exception e)
        {
            // Erreur avant l'enregistrement : rien n'est écrit. Pendant l'enregistrement : à vérifier dans Sage.
            receipt.Uncertain = stage == "enregistrement";
            receipt.State = receipt.Uncertain ? "uncertain" : "failed";
            receipt.Error = stage + " : " + e.Message;
        }
        Save(file, receipt);
        return receipt;
    }
    private static object StockEntryRemoveTest(IBSCIALApplication3 app, Input input)
    {
        if (input.Database != "HOUSE_TEST") throw new InvalidOperationException("Nettoyage réservé à HOUSE_TEST.");
        var file = OrderReceiptPath(input, "stock-entry-");
        var receipt = JsonSerializer.Deserialize<OrderReceipt>(File.ReadAllText(file), Json)!;
        if (receipt.Piece.Length == 0) return new { ok = true, database = input.Database, removed = false, absent = true };
        if (app.FactoryDocumentStock.ExistPiece(DocumentType.DocumentTypeStockMouvIn, receipt.Piece))
            ((IBODocumentStock3)app.FactoryDocumentStock.ReadPiece(DocumentType.DocumentTypeStockMouvIn, receipt.Piece)).Remove();
        receipt.State = "test-removed"; Save(file, receipt);
        return new { ok = true, database = input.Database, piece = receipt.Piece, removed = true, absent = !app.FactoryDocumentStock.ExistPiece(DocumentType.DocumentTypeStockMouvIn, receipt.Piece) };
    }
    private static object Order(IBSCIALApplication3 app, Input input)
    {
        var order = input.Order ?? throw new InvalidOperationException("Bon de commande vide.");
        var file = OrderReceiptPath(input);
        var hash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(input, Json)));
        if (File.Exists(file))
        {
            var previous = JsonSerializer.Deserialize<OrderReceipt>(File.ReadAllText(file), Json)!;
            if (previous.Hash != hash) throw new InvalidOperationException("Cette demande a déjà été utilisée avec un contenu différent.");
            return previous;
        }
        if (order.Lines.Count is < 1 or > 500) throw new InvalidOperationException("Entre 1 et 500 lignes de commande.");
        if (Clean(order.Reference).Length > 17) throw new InvalidOperationException("Référence du bon : 17 caractères maximum.");
        var supplier = Supplier(app, input);
        var devise = Currency(app, input);
        if (!app.FactoryDepot.ExistIntitule(order.DepotIntitule)) throw new InvalidOperationException("Dépôt Sage introuvable : " + order.DepotIntitule);
        var depot = app.FactoryDepot.ReadIntitule(order.DepotIntitule);
        if (!app.CptaApplication.FactoryCollaborateur.ExistNomPrenom(order.CollaborateurNom, order.CollaborateurPrenom)) throw new InvalidOperationException("Acheteur Sage introuvable.");
        var buyer = app.CptaApplication.FactoryCollaborateur.ReadNomPrenom(order.CollaborateurNom, order.CollaborateurPrenom);
        var orderChecked = 0;
        foreach (var line in order.Lines)
        {
            Report(Span(12, 30, orderChecked++, order.Lines.Count), "Contrôle des articles " + orderChecked + "/" + order.Lines.Count);
            if (!app.FactoryArticle.ExistReference(line.ArticleRef)) throw new InvalidOperationException("Article Sage introuvable : " + line.ArticleRef);
            if (line.Quantity <= 0 || line.PriceDev < 0) throw new InvalidOperationException("Quantité positive et prix positif ou nul obligatoires : " + line.ArticleRef);
        }
        var receipt = new OrderReceipt { Database = input.Database, RequestId = input.RequestId, Hash = hash, State = "processing", Uncertain = true, SupplierCtNum = input.SupplierCtNum };
        Save(file, receipt);
        var stage = "initialisation";
        try
        {
            stage = "document"; var process = app.CreateProcess_Document(DocumentType.DocumentTypeAchatCommandeConf);
            var doc = (IBODocumentAchat3)process.Document;
            stage = "fournisseur"; doc.SetDefaultFournisseur(supplier);
            stage = "devise"; doc.Devise = devise;
            stage = "depot"; doc.DepotStockage = depot;
            stage = "acheteur"; doc.Collaborateur = buyer;
            if (Clean(order.Reference).Length > 0) { stage = "reference"; doc.DO_Ref = Clean(order.Reference); }
            var orderAdded = 0;
            foreach (var line in order.Lines)
            {
                Report(Span(30, 85, orderAdded++, order.Lines.Count), "Ligne de commande " + orderAdded + "/" + order.Lines.Count + " : " + line.ArticleRef);
                stage = "ligne " + line.ArticleRef;
                var item = (IBODocumentAchatLigne3)process.AddArticle(app.FactoryArticle.ReadReference(line.ArticleRef), (double)line.Quantity);
                item.DL_PUDevise = (double)line.PriceDev;
            }
            stage = "controle"; Report(88, "Contrôle du bon de commande par Sage");
            if (!process.CanProcess)
            {
                var errors = new List<string>();
                for (var i = 1; i <= process.Errors.Count; i++) errors.Add(process.Errors[i].Text);
                throw new InvalidOperationException(string.Join(" ; ", errors.DefaultIfEmpty("Sage refuse le bon de commande.")));
            }
            stage = "enregistrement"; Report(94, "Enregistrement du bon de commande"); process.Process();
            var result = (IBODocumentAchat3)process.DocumentResult;
            receipt.Piece = Clean(result.DO_Piece);
            receipt.Lines = result.FactoryDocumentLigne.List.Cast<IBODocumentAchatLigne3>().Count();
            receipt.State = "completed"; receipt.Ok = true; receipt.Uncertain = false;
            receipt.Message = "Bon de commande " + receipt.Piece + " créé dans Sage (" + receipt.Lines + " ligne(s)).";
        }
        catch (Exception e) { receipt.State = "uncertain"; receipt.Error = stage + " : " + e.Message; receipt.Uncertain = true; }
        Save(file, receipt);
        return receipt;
    }
    private static object OrderRemoveTest(IBSCIALApplication3 app, Input input)
    {
        if (input.Database != "HOUSE_TEST") throw new InvalidOperationException("Nettoyage réservé à HOUSE_TEST.");
        var receipt = JsonSerializer.Deserialize<OrderReceipt>(File.ReadAllText(OrderReceiptPath(input)), Json)!;
        if (receipt.Piece.Length == 0) return new { ok = true, database = input.Database, removed = false, absent = true };
        if (app.FactoryDocumentAchat.ExistPiece(DocumentType.DocumentTypeAchatCommandeConf, receipt.Piece))
            ((IBODocumentAchat3)app.FactoryDocumentAchat.ReadPiece(DocumentType.DocumentTypeAchatCommandeConf, receipt.Piece)).Remove();
        receipt.State = "test-removed"; Save(OrderReceiptPath(input), receipt);
        return new { ok = true, database = input.Database, piece = receipt.Piece, removed = true, absent = !app.FactoryDocumentAchat.ExistPiece(DocumentType.DocumentTypeAchatCommandeConf, receipt.Piece) };
    }
    private static void Save(string file, OrderReceipt receipt)
    {
        var temp = file + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(receipt, Json));
        File.Move(temp, file, true);
    }
    private sealed class OrderInput
    {
        public string DepotIntitule { get; set; } = ""; public string CollaborateurNom { get; set; } = ""; public string CollaborateurPrenom { get; set; } = "";
        public string Reference { get; set; } = ""; public List<OrderLine> Lines { get; set; } = [];
    }
    private sealed class OrderLine { public string ArticleRef { get; set; } = ""; public decimal Quantity { get; set; } public decimal PriceDev { get; set; } }
    private sealed class StockEntryInput { public string DepotIntitule { get; set; } = ""; public string Reference { get; set; } = ""; public List<StockEntryLine> Lines { get; set; } = []; }
    private sealed class StockEntryLine { public string ArticleRef { get; set; } = ""; public string GammeLabel { get; set; } = ""; public decimal Quantity { get; set; } public decimal Price { get; set; } }
    private sealed class OrderReceipt
    {
        public bool Ok { get; set; } public string Database { get; set; } = ""; public string RequestId { get; set; } = ""; public string Hash { get; set; } = "";
        public string State { get; set; } = ""; public bool Uncertain { get; set; } public string? Error { get; set; } public string? Message { get; set; }
        public string SupplierCtNum { get; set; } = ""; public string Piece { get; set; } = ""; public int Lines { get; set; }
    }
    private sealed class Input
    {
        public string Operation { get; set; } = ""; public string Database { get; set; } = ""; public string RequestId { get; set; } = "";
        public string SupplierCtNum { get; set; } = ""; public string DeviseCode { get; set; } = ""; public List<Line> Lines { get; set; } = [];
        public OrderInput? Order { get; set; }
        public StockEntryInput? StockEntry { get; set; }
    }
    private sealed class Line
    {
        public string Id { get; set; } = ""; public string SupplierRef { get; set; } = ""; public string Designation { get; set; } = ""; public string FamilyCode { get; set; } = "";
        public Dictionary<string, string> InfosLibres { get; set; } = [];
        public List<string> Catalogue { get; set; } = [];
        public string? Barcode { get; set; } public decimal PriceDev { get; set; } public decimal Quantity { get; set; } public string ArticleRef { get; set; } = "";
    }
    private sealed class Created
    {
        public string Id { get; set; } = ""; public string ArticleRef { get; set; } = ""; public string SupplierRef { get; set; } = ""; public string Designation { get; set; } = "";
        public string FamilyCode { get; set; } = ""; public string Barcode { get; set; } = ""; public decimal PriceDev { get; set; } public bool ArticleCreated { get; set; } public bool TariffCreated { get; set; } public bool Verified { get; set; }
    }
    private sealed class Receipt
    {
        public bool Ok { get; set; } public string Database { get; set; } = ""; public string RequestId { get; set; } = ""; public string Hash { get; set; } = "";
        public string State { get; set; } = ""; public bool Uncertain { get; set; } public string? Error { get; set; } public string? Message { get; set; }
        public string SupplierCtNum { get; set; } = ""; public string DeviseCode { get; set; } = ""; public List<Created> Lines { get; set; } = [];
    }
}
