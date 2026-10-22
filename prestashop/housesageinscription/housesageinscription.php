<?php
/**
 * House Store — Inscription client en magasin (QR code) -> création automatique dans Sage.
 *
 * Le formulaire enregistre l'inscription dans la table hs_inscription.
 * Le service SageStockApi (serveur interne) vient chercher les inscriptions toutes les ~15 s
 * via le contrôleur "api" et crée la fiche client dans Sage. Sage n'est jamais exposé à Internet.
 */
if (!defined('_PS_VERSION_')) {
    exit;
}

class HouseSageInscription extends Module
{
    const CFG_SYNC_KEY = 'HSI_SYNC_KEY';

    public function __construct()
    {
        $this->name = 'housesageinscription';
        $this->tab = 'administration';
        $this->version = '1.0.0';
        $this->author = 'House Store';
        $this->need_instance = 0;
        $this->ps_versions_compliancy = ['min' => '1.7.0.0', 'max' => _PS_VERSION_];
        $this->bootstrap = true;

        parent::__construct();

        $this->displayName = 'Inscription client magasin → Sage';
        $this->description = 'Formulaire d\'inscription (QR code en magasin) avec création automatique du client dans Sage.';
    }

    public function install()
    {
        return parent::install()
            && $this->installDb()
            && Configuration::updateValue(self::CFG_SYNC_KEY, self::generateKey());
    }

    public function uninstall()
    {
        // La table est conservée volontairement (historique). La supprimer à la main si besoin.
        return Configuration::deleteByName(self::CFG_SYNC_KEY) && parent::uninstall();
    }

    private function installDb()
    {
        $sql = 'CREATE TABLE IF NOT EXISTS `' . _DB_PREFIX_ . 'hs_inscription` (
            `id_inscription` INT UNSIGNED NOT NULL AUTO_INCREMENT,
            `prenom` VARCHAR(64) NOT NULL DEFAULT \'\',
            `nom` VARCHAR(64) NOT NULL DEFAULT \'\',
            `email` VARCHAR(128) NOT NULL,
            `telephone` VARCHAR(32) NOT NULL DEFAULT \'\',
            `adresse` VARCHAR(128) NOT NULL DEFAULT \'\',
            `complement` VARCHAR(128) NOT NULL DEFAULT \'\',
            `code_postal` VARCHAR(12) NOT NULL DEFAULT \'\',
            `ville` VARCHAR(64) NOT NULL DEFAULT \'\',
            `pays` VARCHAR(64) NOT NULL DEFAULT \'\',
            `optin_marketing` TINYINT(1) NOT NULL DEFAULT 0,
            `id_customer` INT UNSIGNED NOT NULL DEFAULT 0,
            `ip_hash` CHAR(64) NOT NULL DEFAULT \'\',
            `status` VARCHAR(12) NOT NULL DEFAULT \'pending\',
            `ct_num` VARCHAR(17) NOT NULL DEFAULT \'\',
            `message` VARCHAR(255) NOT NULL DEFAULT \'\',
            `attempts` INT UNSIGNED NOT NULL DEFAULT 0,
            `date_add` DATETIME NOT NULL,
            `date_upd` DATETIME NOT NULL,
            PRIMARY KEY (`id_inscription`),
            KEY `status` (`status`),
            KEY `ip_date` (`ip_hash`, `date_add`)
        ) ENGINE=' . _MYSQL_ENGINE_ . ' DEFAULT CHARSET=utf8mb4;';

        return Db::getInstance()->execute($sql);
    }

    public static function generateKey()
    {
        return bin2hex(random_bytes(32));
    }

    /** URL du formulaire (celle à mettre dans le QR code). */
    public function getFormUrl()
    {
        return $this->context->link->getModuleLink($this->name, 'inscription', [], true);
    }

    public function getApiUrl()
    {
        return $this->context->link->getModuleLink($this->name, 'api', [], true);
    }

    /** Page de configuration : clé de synchronisation, QR code, suivi (lecture seule). */
    public function getContent()
    {
        $output = '';
        if (Tools::isSubmit('hsi_regenerate')) {
            Configuration::updateValue(self::CFG_SYNC_KEY, self::generateKey());
            $output .= $this->displayConfirmation('Nouvelle clé générée. Pensez à la reporter dans appsettings.json de SageStockApi.');
        }

        $rows = Db::getInstance()->executeS(
            'SELECT id_inscription, prenom, nom, email, id_customer, status, ct_num, message, date_add
             FROM `' . _DB_PREFIX_ . 'hs_inscription` ORDER BY id_inscription DESC LIMIT 30'
        );

        $this->context->smarty->assign([
            'hsi_form_url' => $this->getFormUrl(),
            'hsi_api_url' => $this->getApiUrl(),
            'hsi_sync_key' => Configuration::get(self::CFG_SYNC_KEY),
            'hsi_action' => $this->context->link->getAdminLink('AdminModules', true, [], ['configure' => $this->name]),
            'hsi_rows' => $rows ?: [],
        ]);

        return $output . $this->display(__FILE__, 'views/templates/admin/configure.tpl');
    }
}
