<?php
/**
 * Point d'accès interrogé par SageStockApi (jamais par un navigateur).
 *   GET  ?action=pending&limit=20   -> inscriptions à créer dans Sage
 *   POST ?action=ack  {id,status,ctNum,message} -> résultat de la création
 * Authentification : en-tête X-Sync-Key = clé affichée dans la configuration du module.
 */
class HouseSageInscriptionApiModuleFrontController extends ModuleFrontController
{
    /** Au-delà, une inscription en erreur n'est plus renvoyée à Sage. */
    const MAX_ATTEMPTS = 5;

    public $ssl = true;
    public $ajax = true;

    public function postProcess()
    {
        $key = isset($_SERVER['HTTP_X_SYNC_KEY']) ? (string) $_SERVER['HTTP_X_SYNC_KEY'] : '';
        $expected = (string) Configuration::get(HouseSageInscription::CFG_SYNC_KEY);
        if ($expected === '' || !hash_equals($expected, $key)) {
            $this->json(['error' => 'unauthorized'], 401);
        }

        switch (Tools::getValue('action')) {
            case 'pending':
                $this->pending((int) Tools::getValue('limit', 20));
                break;
            case 'ack':
                $this->ack();
                break;
            default:
                $this->json(['error' => 'unknown action'], 400);
        }
    }

    private function pending($limit)
    {
        $limit = max(1, min(100, $limit));
        $rows = Db::getInstance()->executeS(
            'SELECT * FROM `' . _DB_PREFIX_ . 'hs_inscription`
             WHERE status = \'pending\' OR (status = \'error\' AND attempts < ' . (int) self::MAX_ATTEMPTS . ')
             ORDER BY id_inscription ASC LIMIT ' . (int) $limit
        );

        $items = [];
        foreach ($rows ?: [] as $r) {
            $items[] = [
                'id' => (int) $r['id_inscription'],
                'prenom' => $r['prenom'],
                'nom' => $r['nom'],
                'email' => $r['email'],
                'telephone' => $r['telephone'],
                'adresse' => $r['adresse'],
                'complement' => $r['complement'],
                'codePostal' => $r['code_postal'],
                'ville' => $r['ville'],
                'pays' => $r['pays'],
                'optinMarketing' => (bool) $r['optin_marketing'],
                'createdAt' => $r['date_add'],
            ];
        }
        $this->json(['items' => $items]);
    }

    private function ack()
    {
        $body = json_decode((string) Tools::file_get_contents('php://input'), true);
        $id = isset($body['id']) ? (int) $body['id'] : 0;
        $status = isset($body['status']) ? (string) $body['status'] : '';
        if ($id <= 0 || !in_array($status, ['created', 'duplicate', 'error'], true)) {
            $this->json(['error' => 'invalid payload'], 400);
        }

        $ctNum = Tools::substr((string) (isset($body['ctNum']) ? $body['ctNum'] : ''), 0, 17);
        $message = Tools::substr((string) (isset($body['message']) ? $body['message'] : ''), 0, 255);

        Db::getInstance()->execute(
            'UPDATE `' . _DB_PREFIX_ . 'hs_inscription` SET
                status = \'' . pSQL($status) . '\',
                ct_num = \'' . pSQL($ctNum) . '\',
                message = \'' . pSQL($message) . '\',
                attempts = attempts + 1,
                date_upd = NOW()
             WHERE id_inscription = ' . (int) $id
        );
        $this->json(['ok' => true]);
    }

    private function json(array $data, $code = 200)
    {
        http_response_code($code);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        echo json_encode($data, JSON_UNESCAPED_UNICODE);
        exit;
    }
}
