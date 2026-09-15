const express = require('express');
const bodyParser = require('body-parser');
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const cron = require('node-cron');
const { open, insertEncaissement, querySummary } = require('./db');

const CONFIG_PATH = path.join(__dirname, 'config.json');

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    const example = path.join(__dirname, 'config.example.json');
    if (fs.existsSync(example)) fs.copyFileSync(example, CONFIG_PATH);
  }
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}

const app = express();
app.use(bodyParser.json({ limit: '10mb' }));

// API key protection middleware
function requireApiKey(req, res, next) {
  // allow reading config without key
  if (req.method === 'GET' && req.path === '/config') return next();

  const key = (config && config.apiKey) || process.env.API_KEY;
  if (!key) {
    return res.status(403).json({ ok: false, error: 'API key not configured. Please set `apiKey` in config.json or API_KEY env var.' });
  }
  const auth = String(req.headers['authorization'] || '');
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m || m[1] !== key) {
    return res.status(401).json({ ok: false, error: 'Invalid API key' });
  }
  return next();
}

app.use(requireApiKey);
const db = open();

let config = loadConfig();

function createTransport() {
  if (!config || !config.smtp) throw new Error('SMTP not configured');
  return nodemailer.createTransport(config.smtp);
}

app.get('/config', (req, res) => res.json({ ok: true, config }));

app.post('/config', (req, res) => {
  const newCfg = req.body;
  config = Object.assign({}, config, newCfg);
  saveConfig(config);
  res.json({ ok: true, config });
});

app.post('/encaissement', async (req, res) => {
  try {
    const { type = 'comptant', amount = 0, details = '', imageBase64 = null, createdAt = new Date().toISOString() } = req.body;

    let imagePath = null;
    if (imageBase64) {
      const matches = imageBase64.match(/^data:(.+);base64,(.+)$/);
      const data = matches ? matches[2] : imageBase64;
      const buffer = Buffer.from(data, 'base64');
      const fname = `img-${Date.now()}.png`;
      imagePath = path.join(__dirname, 'attachments', fname);
      if (!fs.existsSync(path.dirname(imagePath))) fs.mkdirSync(path.dirname(imagePath), { recursive: true });
      fs.writeFileSync(imagePath, buffer);
    }

    insertEncaissement(db, { type, amount: Number(amount), details: JSON.stringify(details), image_path: imagePath, created_at: createdAt }, (err, id) => {
      if (err) {
        console.error('DB insert error', err);
        return res.status(500).json({ ok: false, error: err.message });
      }
      // send transactional email
      (async () => {
        try {
          const transporter = createTransport();
          const to = config.recipients || [];
          const subject = `Encaissement ${type} - ${amount} ${config.currency || ''}`;
          const html = `<p>Encaissement enregistré :</p><ul><li>Type: ${type}</li><li>Montant: ${amount}</li><li>Détails: ${JSON.stringify(details)}</li><li>Date: ${createdAt}</li></ul>`;
          const mail = {
            from: config.from || (config.smtp && config.smtp.auth && config.smtp.auth.user) || 'no-reply',
            to: to.join(','),
            subject,
            html
          };
          if (imagePath) mail.attachments = [{ filename: path.basename(imagePath), path: imagePath }];
          await transporter.sendMail(mail);
        } catch (e) {
          console.error('Email send error', e);
        }
      })();

      res.json({ ok: true, id });
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/send-test', async (req, res) => {
  try {
    const transporter = createTransport();
    const to = config.recipients || [];
    await transporter.sendMail({
      from: config.from || (config.smtp && config.smtp.auth && config.smtp.auth.user) || 'no-reply',
      to: to.join(','),
      subject: 'Test encaissements-email-service',
      text: 'Test email from encaissements-email-service'
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('Test email failed', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Scheduler: send summaries at configured times
function scheduleSummaries() {
  const times = (config.summary && config.summary.summaryTimes) || ['12:00', '18:00'];
  times.forEach(t => {
    const [hour, minute] = t.split(':').map(s => s.padStart(2, '0'));
    const cronExpr = `${minute} ${hour} * * *`;
    cron.schedule(cronExpr, async () => {
      try {
        const since = new Date();
        since.setHours(0, 0, 0, 0);
        const sinceIso = since.toISOString();
        querySummary(db, sinceIso, async (err, rows) => {
          if (err) return console.error('Summary query error', err);
          const lines = rows.map(r => `Type: ${r.type} — Count: ${r.count} — Total: ${r.total || 0}`).join('\n');
          const transporter = createTransport();
          await transporter.sendMail({
            from: config.from || (config.smtp && config.smtp.auth && config.smtp.auth.user) || 'no-reply',
            to: (config.recipients || []).join(','),
            subject: `Récapitulatif encaissements ${t} (${new Date().toLocaleDateString()})`,
            text: `Récapitulatif des encaissements depuis ${sinceIso}:\n\n${lines}`
          });
        });
      } catch (e) {
        console.error('Scheduled summary error', e);
      }
    }, { timezone: (config.summary && config.summary.timezone) || 'UTC' });
  });
}

scheduleSummaries();

const PORT = process.env.PORT || 3400;
app.listen(PORT, () => console.log(`encaissements-email-service listening on ${PORT}`));
