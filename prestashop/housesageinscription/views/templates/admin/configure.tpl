<div class="panel">
  <h3><i class="icon-qrcode"></i> QR code à afficher en magasin</h3>
  <div class="row">
    <div class="col-md-4 text-center">
      <div id="hsi-qr" style="display:inline-block;padding:12px;background:#fff"></div>
      <p><a href="#" id="hsi-qr-dl" class="btn btn-default"><i class="icon-download"></i> Télécharger le QR code (PNG)</a></p>
    </div>
    <div class="col-md-8">
      <p><strong>Adresse du formulaire :</strong><br>
        <a href="{$hsi_form_url|escape:'html':'UTF-8'}" target="_blank" rel="noopener">{$hsi_form_url|escape:'html':'UTF-8'}</a></p>
      <p class="help-block">Imprimez ce QR code (comptoir, caisse, vitrine). Le client scanne, remplit le formulaire,
        et sa fiche est créée automatiquement dans Sage en quelques secondes. Aucune validation manuelle.</p>
    </div>
  </div>
</div>

<div class="panel">
  <h3><i class="icon-link"></i> Liaison avec Sage (SageStockApi)</h3>
  <p>À reporter dans <code>appsettings.json</code> de SageStockApi, section <code>ClientSync</code> :</p>
  <pre style="white-space:pre-wrap">"RemoteBaseUrl": "{$hsi_api_url|escape:'html':'UTF-8'}",
"ApiKey": "{$hsi_sync_key|escape:'html':'UTF-8'}"</pre>
  <form method="post" action="{$hsi_action|escape:'html':'UTF-8'}"
        onsubmit="return confirm('Générer une nouvelle clé ? La synchronisation s\'arrêtera tant que la nouvelle clé n\'est pas reportée dans SageStockApi.');">
    <button type="submit" name="hsi_regenerate" value="1" class="btn btn-default"><i class="icon-refresh"></i> Générer une nouvelle clé</button>
  </form>
</div>

<div class="panel">
  <h3><i class="icon-list"></i> Dernières inscriptions (suivi)</h3>
  <table class="table">
    <thead><tr><th>#</th><th>Date</th><th>Client</th><th>E-mail</th><th>Compte en ligne</th><th>Statut</th><th>N° Sage</th><th>Détail</th></tr></thead>
    <tbody>
    {foreach $hsi_rows as $r}
      <tr>
        <td>{$r.id_inscription|intval}</td>
        <td>{$r.date_add|escape:'html':'UTF-8'}</td>
        <td>{$r.prenom|escape:'html':'UTF-8'} {$r.nom|escape:'html':'UTF-8'}</td>
        <td>{$r.email|escape:'html':'UTF-8'}</td>
        <td>{if $r.id_customer > 0}n° {$r.id_customer|intval}{else}—{/if}</td>
        <td>
          {if $r.status == 'created'}<span class="label label-success">Créé dans Sage</span>
          {elseif $r.status == 'duplicate'}<span class="label label-info">Déjà client</span>
          {elseif $r.status == 'error'}<span class="label label-danger">Erreur</span>
          {else}<span class="label label-warning">En attente</span>{/if}
        </td>
        <td>{$r.ct_num|escape:'html':'UTF-8'}</td>
        <td>{$r.message|escape:'html':'UTF-8'}</td>
      </tr>
    {foreachelse}
      <tr><td colspan="8" class="text-center text-muted">Aucune inscription pour le moment.</td></tr>
    {/foreach}
    </tbody>
  </table>
</div>

<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
<script>
  (function () {
    var box = document.getElementById('hsi-qr');
    if (!window.QRCode || !box) return;
    new QRCode(box, { text: {$hsi_form_url|json_encode nofilter}, width: 240, height: 240, correctLevel: QRCode.CorrectLevel.M });
    document.getElementById('hsi-qr-dl').addEventListener('click', function (e) {
      e.preventDefault();
      var canvas = box.querySelector('canvas');
      if (!canvas) return;
      var a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = 'qr-inscription-house-store.png';
      a.click();
    });
  })();
</script>
