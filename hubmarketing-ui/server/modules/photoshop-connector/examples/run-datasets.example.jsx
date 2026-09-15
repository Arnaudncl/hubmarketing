#target photoshop
app.displayDialogs = DialogModes.NO;

(function () {
  var templateFile = new File("C:/Templates/Promo/template-catalogue.psd");
  var csvFile = new File("<RUN_DIR_ABSOLU>/photoshop-datasets.csv");
  var outFolder = new Folder("<RUN_DIR_ABSOLU>/output");

  if (!templateFile.exists) throw new Error("Template PSD introuvable: " + templateFile.fsName);
  if (!csvFile.exists) throw new Error("CSV datasets introuvable: " + csvFile.fsName);
  if (!outFolder.exists) outFolder.create();

  var doc = app.open(templateFile);

  // Import variables si disponible dans votre version Photoshop.
  if (typeof doc.importVariables === "function") {
    try {
      doc.importVariables(csvFile);
    } catch (e) {
      alert("Import Variables automatique indisponible. Import manuel requis.\nErreur: " + e);
    }
  }

  if (!doc.dataSets || doc.dataSets.length === 0) {
    throw new Error("Aucun dataset disponible dans le document.");
  }

  var exportOptions = new ExportOptionsSaveForWeb();
  exportOptions.format = SaveDocumentType.PNG;
  exportOptions.PNG8 = false;
  exportOptions.optimized = true;

  function safeName(name, idx) {
    return (name || ("dataset_" + idx)).replace(/[\\/:*?"<>|]/g, "_");
  }

  for (var i = 0; i < doc.dataSets.length; i++) {
    var ds = doc.dataSets[i];
    ds.apply();
    var outFile = new File(outFolder.fsName + "/" + safeName(ds.name, i + 1) + ".png");
    doc.exportDocument(outFile, ExportType.SAVEFORWEB, exportOptions);
  }

  doc.close(SaveOptions.DONOTSAVECHANGES);
  alert("Export datasets terminé.");
})();
