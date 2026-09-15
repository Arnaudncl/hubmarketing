# Encaissements Email Service

Standalone Node service to receive encaissement events and send transactional emails and scheduled summaries.

Install

```bash
cd encaissements-email-service
npm install
cp config.example.json config.json
# edit config.json to set SMTP and recipients
npm start
```

Endpoints

- `GET /config` — returns current config
- `POST /config` — update config (JSON body)
- `POST /encaissement` — record encaissement and send transactional email
  - body: `{ type, amount, details, imageBase64, createdAt }`
- `POST /send-test` — send a test email to configured recipients

Scheduler

Configured times in `config.json` under `summary.summaryTimes` (e.g. `["12:00","18:00"]`). Service uses `node-cron` to schedule summary emails.

Notes

- Stores data in `encaissements.db` (SQLite) in the service folder.
- Attachments are saved to `attachments/`.
