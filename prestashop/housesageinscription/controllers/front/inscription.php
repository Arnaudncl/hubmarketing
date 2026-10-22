<?php
/**
 * Formulaire d'inscription client (cible du QR code en magasin).
 * URL : /module/housesageinscription/inscription
 */
class HouseSageInscriptionInscriptionModuleFrontController extends ModuleFrontController
{
    /** Nombre max d'inscriptions par adresse IP sur 10 minutes (anti-abus). */
    const MAX_PER_IP = 5;

    public $ssl = true;

    private $errors_list = [];
    private $values = [];

    public function setMedia()
    {
        parent::setMedia();
        $this->registerStylesheet(
            'hsi-inscription',
            'modules/' . $this->module->name . '/views/css/inscription.css',
            ['media' => 'all', 'priority' => 200]
        );
    }

    public function postProcess()
    {
        if (!Tools::isSubmit('hsi_submit')) {
            return;
        }

        $this->values = $this->readForm();

        // Champ piège invisible : rempli uniquement par les robots
        if (Tools::getValue('website') !== '') {
            Tools::redirect($this->context->link->getModuleLink($this->module->name, 'inscription', ['ok' => 1], true));
        }
        if (Tools::getValue('token') !== Tools::getToken(false)) {
            $this->errors_list[] = 'La page a expiré, merci de renvoyer le formulaire.';
        }

        $this->validate($this->values);

        $ipHash = hash('sha256', Tools::getRemoteAddr() . _COOKIE_KEY_);
        $recent = (int) Db::getInstance()->getValue(
            'SELECT COUNT(*) FROM `' . _DB_PREFIX_ . 'hs_inscription`
             WHERE ip_hash = \'' . pSQL($ipHash) . '\' AND date_add > DATE_SUB(NOW(), INTERVAL 10 MINUTE)'
        );
        if ($recent >= self::MAX_PER_IP) {
            $this->errors_list[] = 'Trop d\'inscriptions depuis cet appareil. Merci de réessayer dans quelques minutes.';
        }

        if ($this->errors_list) {
            return;
        }

        $v = $this->values;
        $now = date('Y-m-d H:i:s');
        Db::getInstance()->insert('hs_inscription', [
            'prenom' => pSQL($v['prenom']),
            'nom' => pSQL($v['nom']),
            'email' => pSQL($v['email']),
            'telephone' => pSQL($v['telephone']),
            'adresse' => pSQL($v['adresse']),
            'complement' => pSQL($v['complement']),
            'code_postal' => pSQL($v['code_postal']),
            'ville' => pSQL($v['ville']),
            'pays' => pSQL($v['pays']),
            'optin_marketing' => $v['optin_marketing'] ? 1 : 0,
            'ip_hash' => pSQL($ipHash),
            'status' => 'pending',
            'date_add' => $now,
            'date_upd' => $now,
        ]);
        $idInscription = (int) Db::getInstance()->Insert_ID();

        // Compte client de la boutique en ligne (un échec ici ne bloque jamais l'envoi vers Sage).
        // Client déjà connecté (ex. connexion Google automatique) : on rattache son compte existant.
        $account = $this->isLogged()
            ? ['id' => (int) $this->context->customer->id, 'state' => 'existing']
            : $this->createShopAccount($v);
        if ($account['id'] > 0) {
            Db::getInstance()->update('hs_inscription', ['id_customer' => (int) $account['id']], 'id_inscription = ' . $idInscription);
        }

        // Post/Redirect/Get : évite la double inscription si le client actualise la page
        Tools::redirect($this->context->link->getModuleLink($this->module->name, 'inscription', [
            'ok' => 1,
            'p' => $v['prenom'],
            'c' => $account['state'],
        ], true));
    }

    /**
     * Crée le compte client PrestaShop avec un mot de passe aléatoire, puis envoie un e-mail
     * de bienvenue contenant le lien pour choisir son mot de passe (mécanisme "mot de passe oublié").
     *
     * @return array{id:int, state:string} state = created | existing | failed
     */
    private function createShopAccount(array $v)
    {
        try {
            $existingId = (int) Customer::customerExists($v['email'], true, true);
            if ($existingId > 0) {
                return ['id' => $existingId, 'state' => 'existing'];
            }
            if (!Validate::isCustomerName($v['prenom']) || !Validate::isCustomerName($v['nom'])) {
                return ['id' => 0, 'state' => 'failed'];
            }

            $crypto = PrestaShop\PrestaShop\Adapter\ServiceLocator::get('\\PrestaShop\\PrestaShop\\Core\\Crypto\\Hashing');

            $customer = new Customer();
            $customer->firstname = $v['prenom'];
            $customer->lastname = $v['nom'];
            $customer->email = $v['email'];
            $customer->passwd = $crypto->hash(Tools::passwdGen(20));
            $customer->is_guest = 0;
            $customer->active = 1;
            $customer->id_shop = (int) $this->context->shop->id;
            $customer->id_lang = (int) $this->context->language->id;
            $customer->newsletter = (bool) $v['optin_marketing'];
            if ($customer->newsletter) {
                $customer->newsletter_date_add = date('Y-m-d H:i:s');
                $customer->ip_registration_newsletter = Tools::getRemoteAddr();
            }
            if (!$customer->add()) {
                return ['id' => 0, 'state' => 'failed'];
            }
            Hook::exec('actionCustomerAccountAdd', ['newCustomer' => $customer]);

            $this->addAddress($customer, $v);
            $this->sendWelcomeEmail($customer);

            return ['id' => (int) $customer->id, 'state' => 'created'];
        } catch (Exception $e) {
            PrestaShopLogger::addLog('housesageinscription : création du compte en ligne impossible — ' . $e->getMessage(), 3);
            return ['id' => 0, 'state' => 'failed'];
        }
    }

    private function addAddress(Customer $customer, array $v)
    {
        if ($v['adresse'] === '' || $v['ville'] === '' || $v['code_postal'] === '') {
            return;
        }
        $idLang = (int) $this->context->language->id;
        $idCountry = (int) Country::getIdByName($idLang, $v['pays']) ?: (int) Configuration::get('PS_COUNTRY_DEFAULT');
        $country = new Country($idCountry);
        if ($country->need_zip_code && !$country->checkZipCode($v['code_postal'])) {
            return;
        }

        $address = new Address();
        $address->id_customer = (int) $customer->id;
        $address->id_country = $idCountry;
        $address->alias = 'Mon adresse';
        $address->firstname = $customer->firstname;
        $address->lastname = $customer->lastname;
        $address->address1 = $v['adresse'];
        $address->address2 = $v['complement'];
        $address->postcode = $v['code_postal'];
        $address->city = $v['ville'];
        $address->phone = $v['telephone'];
        if ($address->validateFields(false) === true) {
            $address->add();
        }
    }

    private function sendWelcomeEmail(Customer $customer)
    {
        $customer->stampResetPasswordToken();
        $customer->update();

        $url = $this->context->link->getPageLink('password', true, null,
            'token=' . $customer->secure_key
            . '&id_customer=' . (int) $customer->id
            . '&reset_token=' . $customer->reset_password_token);

        Mail::Send(
            (int) $this->context->language->id,
            'hsi_welcome',
            'Bienvenue ! Choisissez le mot de passe de votre compte',
            [
                '{firstname}' => $customer->firstname,
                '{lastname}' => $customer->lastname,
                '{email}' => $customer->email,
                '{url}' => $url,
            ],
            $customer->email,
            $customer->firstname . ' ' . $customer->lastname,
            null,
            null,
            null,
            null,
            _PS_MODULE_DIR_ . $this->module->name . '/mails/'
        );
    }

    public function initContent()
    {
        parent::initContent();

        $this->context->smarty->assign([
            'hsi_done' => (bool) Tools::getValue('ok'),
            'hsi_name' => Tools::substr(strip_tags((string) Tools::getValue('p')), 0, 40),
            'hsi_account' => (string) Tools::getValue('c'),
            'hsi_logged' => $this->isLogged(),
            'hsi_errors' => $this->errors_list,
            'hsi_v' => $this->values + $this->defaults(),
            'hsi_token' => Tools::getToken(false),
            'hsi_action' => $this->context->link->getModuleLink($this->module->name, 'inscription', [], true),
            'hsi_privacy_url' => $this->context->link->getCMSLink((int) Configuration::get('PS_CONDITIONS_CMS_ID')),
            'hsi_shop' => Configuration::get('PS_SHOP_NAME'),
        ]);

        $this->setTemplate('module:' . $this->module->name . '/views/templates/front/inscription.tpl');
    }

    public function getBreadcrumbLinks()
    {
        $breadcrumb = parent::getBreadcrumbLinks();
        $breadcrumb['links'][] = ['title' => 'Inscription', 'url' => ''];
        return $breadcrumb;
    }

    private function isLogged()
    {
        return Validate::isLoadedObject($this->context->customer) && $this->context->customer->isLogged();
    }

    /** Valeurs initiales : préremplies depuis le compte si le client est connecté (ex. via Google). */
    private function defaults()
    {
        if ($this->isLogged()) {
            $c = $this->context->customer;
            $v = [
                'prenom' => $c->firstname, 'nom' => $c->lastname, 'email' => $c->email,
                'telephone' => '', 'adresse' => '', 'complement' => '', 'code_postal' => '',
                'ville' => '', 'pays' => 'France', 'optin_marketing' => (bool) $c->newsletter, 'consent' => false,
            ];
            $addresses = $c->getAddresses((int) $this->context->language->id);
            if ($addresses) {
                $a = $addresses[0];
                $v['telephone'] = $a['phone_mobile'] ?: $a['phone'];
                $v['adresse'] = $a['address1'];
                $v['complement'] = $a['address2'];
                $v['code_postal'] = $a['postcode'];
                $v['ville'] = $a['city'];
                $v['pays'] = $a['country'];
            }
            return $v;
        }

        return [
            'prenom' => '', 'nom' => '', 'email' => '', 'telephone' => '', 'adresse' => '', 'complement' => '', 'code_postal' => '',
            'ville' => '', 'pays' => 'France', 'optin_marketing' => false, 'consent' => false,
        ];
    }

    private function readForm()
    {
        $get = function ($name, $max) {
            return Tools::substr(trim(strip_tags((string) Tools::getValue($name, ''))), 0, $max);
        };

        return [
            'prenom' => $get('prenom', 64),
            'nom' => $get('nom', 64),
            // Client connecté : l'e-mail est celui de son compte (non modifiable)
            'email' => $this->isLogged()
                ? Tools::strtolower($this->context->customer->email)
                : Tools::strtolower($get('email', 128)),
            'telephone' => $get('telephone', 32),
            'adresse' => $get('adresse', 128),
            'complement' => $get('complement', 128),
            'code_postal' => $get('code_postal', 12),
            'ville' => $get('ville', 64),
            'pays' => $get('pays', 64) ?: 'France',
            'optin_marketing' => (bool) Tools::getValue('optin_marketing'),
            'consent' => (bool) Tools::getValue('consent'),
        ];
    }

    private function validate(array $v)
    {
        if ($v['nom'] === '') {
            $this->errors_list[] = 'Le nom est obligatoire.';
        }
        if ($v['prenom'] === '') {
            $this->errors_list[] = 'Le prénom est obligatoire.';
        }
        if (!Validate::isEmail($v['email'])) {
            $this->errors_list[] = 'L\'adresse e-mail n\'est pas valide.';
        }
        if ($v['telephone'] !== '' && !Validate::isPhoneNumber($v['telephone'])) {
            $this->errors_list[] = 'Le numéro de téléphone n\'est pas valide.';
        }
        if (!$v['consent']) {
            $this->errors_list[] = 'Merci d\'accepter l\'utilisation de vos données pour créer votre compte client.';
        }
    }
}
