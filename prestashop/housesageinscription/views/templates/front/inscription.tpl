{extends file='page.tpl'}

{block name='page_title'}{/block}

{block name='page_content'}
<div class="hsi">
  {if $hsi_done}
    <div class="hsi-done">
      <div class="hsi-check" aria-hidden="true">✓</div>
      <h1>Merci{if $hsi_name} {$hsi_name|escape:'html':'UTF-8'}{/if} !</h1>
      <p>Votre inscription est enregistrée. Vous pouvez présenter cet écran en caisse.</p>
      {if $hsi_account == 'created'}
        <p>Votre compte en ligne est créé : vous allez recevoir un e-mail pour choisir votre mot de passe.</p>
      {elseif $hsi_account == 'existing'}
        <p>Votre inscription est rattachée à votre compte en ligne.</p>
      {/if}
      <p class="hsi-muted">{$hsi_shop|escape:'html':'UTF-8'}</p>
    </div>
  {else}
    <h1 class="hsi-title">Créer mon compte client</h1>
    <p class="hsi-muted">Moins d'une minute. Vos informations sont utilisées uniquement par {$hsi_shop|escape:'html':'UTF-8'}.</p>
    {if $hsi_logged}
      <p class="hsi-logged">Connecté en tant que <strong>{$hsi_v.email|escape:'html':'UTF-8'}</strong> : vos informations sont préremplies, vérifiez-les puis validez.</p>
    {/if}

    {if $hsi_errors}
      <div class="hsi-errors" role="alert">
        <ul>{foreach $hsi_errors as $e}<li>{$e|escape:'html':'UTF-8'}</li>{/foreach}</ul>
      </div>
    {/if}

    <form method="post" action="{$hsi_action|escape:'html':'UTF-8'}" novalidate>
      <input type="hidden" name="token" value="{$hsi_token|escape:'html':'UTF-8'}">
      <div class="hsi-hp" aria-hidden="true">
        <label>Site web <input type="text" name="website" tabindex="-1" autocomplete="off"></label>
      </div>

      <div class="hsi-row">
        <label>Prénom *
          <input type="text" name="prenom" required maxlength="64" autocomplete="given-name" value="{$hsi_v.prenom|escape:'html':'UTF-8'}">
        </label>
        <label>Nom *
          <input type="text" name="nom" required maxlength="64" autocomplete="family-name" value="{$hsi_v.nom|escape:'html':'UTF-8'}">
        </label>
      </div>

      <label>E-mail *
        <input type="email" name="email" required maxlength="128" autocomplete="email" inputmode="email" value="{$hsi_v.email|escape:'html':'UTF-8'}" {if $hsi_logged}readonly{/if}>
      </label>
      <label>Téléphone
        <input type="tel" name="telephone" maxlength="32" autocomplete="tel" value="{$hsi_v.telephone|escape:'html':'UTF-8'}">
      </label>

      <label>Adresse
        <input type="text" name="adresse" maxlength="128" autocomplete="address-line1" value="{$hsi_v.adresse|escape:'html':'UTF-8'}">
      </label>
      <label>Complément d'adresse
        <input type="text" name="complement" maxlength="128" autocomplete="address-line2" value="{$hsi_v.complement|escape:'html':'UTF-8'}">
      </label>
      <div class="hsi-row">
        <label class="hsi-cp">Code postal
          <input type="text" name="code_postal" maxlength="12" inputmode="numeric" autocomplete="postal-code" value="{$hsi_v.code_postal|escape:'html':'UTF-8'}">
        </label>
        <label>Ville
          <input type="text" name="ville" maxlength="64" autocomplete="address-level2" value="{$hsi_v.ville|escape:'html':'UTF-8'}">
        </label>
      </div>
      <label>Pays
        <input type="text" name="pays" maxlength="64" autocomplete="country-name" value="{$hsi_v.pays|escape:'html':'UTF-8'}">
      </label>

      <label class="hsi-check-line">
        <input type="checkbox" name="optin_marketing" value="1" {if $hsi_v.optin_marketing}checked{/if}>
        <span>J'accepte de recevoir les offres et nouveautés par e-mail (désinscription possible à tout moment).</span>
      </label>
      <label class="hsi-check-line">
        <input type="checkbox" name="consent" value="1" required {if $hsi_v.consent}checked{/if}>
        <span>J'accepte que mes données soient utilisées pour créer mon compte client. *
          <a href="{$hsi_privacy_url|escape:'html':'UTF-8'}" target="_blank" rel="noopener">En savoir plus</a></span>
      </label>

      <button type="submit" name="hsi_submit" value="1" class="btn btn-primary hsi-submit">Valider mon inscription</button>
      <p class="hsi-muted hsi-small">* Champs obligatoires</p>
    </form>
  {/if}
</div>
{/block}
