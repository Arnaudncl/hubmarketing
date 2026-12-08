import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

const API = "/api";

const T = {
  bg: "#f4f6f9",
  panel: "#ffffff",
  border: "rgba(28,41,58,0.10)",
  blue: "#2e7cf6",
  green: "#21b573",
  red: "#eb5757",
  orange: "#f2994a",
  ink: "#1f2d3d",
  inkDim: "#4c6278",
  inkMuted: "#7b8c9f",
  inkDeep: "#9aa9b7",
  panelRaised: "#f8fafc",
};

const STEPS = [
  { id: "source", label: "Images produit" },
  { id: "brief", label: "Brief" },
  { id: "proposals", label: "Propositions" },
  { id: "prompts", label: "Prompts" },
];

const CHANNEL_OPTIONS = ["Instagram", "Facebook", "Google Ads", "Print / PLV", "Site web"];
const TONE_OPTIONS = ["Premium chaleureux", "Moderne minimal", "Promo agressive", "Design editorial", "Luxe sobre"];

const Btn = ({ onClick, disabled, primary, ghost, small, children, style = {}, type = "button" }) => (
  <button type={type} onClick={onClick} disabled={disabled} style={{
    padding: small ? "6px 10px" : "9px 16px",
    borderRadius: 9,
    border: ghost ? `1px solid ${T.border}` : "none",
    cursor: disabled ? "not-allowed" : "pointer",
    fontWeight: 700,
    fontSize: small ? 11 : 13,
    background: primary ? T.blue : ghost ? "transparent" : T.panelRaised,
    color: primary ? "#fff" : T.inkDim,
    opacity: disabled ? 0.55 : 1,
    fontFamily: "inherit",
    ...style,
  }}>{children}</button>
);

const Tag = ({ label, color = T.blue }) => (
  <span style={{ display: "inline-block", padding: "2px 8px", borderRadius: 999, fontSize: 10, fontWeight: 700, background: `${color}22`, color }}>{label}</span>
);

const Label = ({ children }) => (
  <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.2, textTransform: "uppercase", color: T.inkDeep, marginBottom: 5 }}>{children}</div>
);

const Divider = () => <div style={{ height: 1, background: T.border, margin: "12px 0" }} />;

const Input = React.forwardRef(({ value, onChange, placeholder, type = "text", style = {} }, ref) => (
  <input
    ref={ref}
    value={value}
    onChange={(e) => onChange(e.target.value)}
    placeholder={placeholder}
    type={type}
    style={{
      width: "100%",
      padding: "8px 10px",
      border: `1px solid ${T.border}`,
      borderRadius: 8,
      fontSize: 13,
      background: T.panelRaised,
      color: T.ink,
      boxSizing: "border-box",
      fontFamily: "inherit",
      outline: "none",
      ...style,
    }}
  />
));

function TextArea({ value, onChange, placeholder, rows = 3 }) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      rows={rows}
      style={{
        width: "100%",
        padding: "8px 10px",
        border: `1px solid ${T.border}`,
        borderRadius: 8,
        fontSize: 13,
        background: T.panelRaised,
        color: T.ink,
        boxSizing: "border-box",
        fontFamily: "inherit",
        outline: "none",
        resize: "vertical",
      }}
    />
  );
}

function Modal({ title, onClose, children, width = 620 }) {
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ width, maxWidth: "94vw", maxHeight: "86vh", background: T.panel, borderRadius: 14, boxShadow: "0 20px 60px rgba(0,0,0,.25)", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 16px", borderBottom: `1px solid ${T.border}` }}>
          <div style={{ fontWeight: 800, fontSize: 14, color: T.ink }}>{title}</div>
          <button onClick={onClose} style={{ border: "none", background: "transparent", cursor: "pointer", color: T.inkMuted, fontSize: 18, lineHeight: 1 }}>x</button>
        </div>
        <div style={{ flex: 1, overflow: "auto", padding: 16 }}>{children}</div>
      </div>
    </div>
  );
}

function fmtPrice(v) {
  const n = parseFloat(String(v || 0).replace(",", ".")) || 0;
  if (n <= 0) return "";
  return `${Math.round(n).toLocaleString("fr-FR")} XPF`;
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function StepBar({ current, onGo }) {
  const idx = STEPS.findIndex((s) => s.id === current);
  return (
    <div style={{ display: "flex", alignItems: "center" }}>
      {STEPS.map((s, i) => {
        const done = i < idx;
        const active = i === idx;
        return (
          <React.Fragment key={s.id}>
            <button
              onClick={() => done && onGo(s.id)}
              style={{
                border: "none",
                background: "transparent",
                padding: "12px 14px",
                color: active ? T.blue : done ? T.green : T.inkDeep,
                fontWeight: active ? 700 : 600,
                fontSize: 12,
                display: "flex",
                alignItems: "center",
                gap: 7,
                cursor: done ? "pointer" : "default",
                borderBottom: active ? `2px solid ${T.blue}` : "2px solid transparent",
              }}
            >
              <span style={{ width: 18, height: 18, borderRadius: "50%", display: "inline-flex", alignItems: "center", justifyContent: "center", background: active ? T.blue : done ? T.green : T.border, color: active || done ? "#fff" : T.inkMuted, fontSize: 10, fontWeight: 800 }}>
                {done ? "✓" : i + 1}
              </span>
              {s.label}
            </button>
            {i < STEPS.length - 1 && <div style={{ width: 18, height: 1, background: T.border }} />}
          </React.Fragment>
        );
      })}
    </div>
  );
}

function ProductPickerModal({ onClose, onSelect }) {
  const [loading, setLoading] = useState(true);
  const [products, setProducts] = useState([]);
  const [search, setSearch] = useState("");
  const searchRef = useRef(null);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      fetch(`${API}/sage/products`).then((r) => r.json()).catch(() => ({ rows: [] })),
      fetch(`${API}/prestashop/products?limit=3000&lite=1`).then((r) => r.json()).catch(() => ({ rows: [] })),
      fetch(`${API}/prestashop/combinations?limit=30000&lite=1`).then((r) => r.json()).catch(() => ({ rows: [] })),
    ]).then(([sage, ps, combos]) => {
      const sageRows = Array.isArray(sage?.rows) ? sage.rows : [];
      const psRows = Array.isArray(ps?.rows) ? ps.rows : [];
      const comboRows = Array.isArray(combos?.rows) ? combos.rows : [];
      const psByRef = new Map(psRows.map((p) => [String(p.reference || p.ref || "").trim().toUpperCase(), p]));
      const psById = new Map(psRows.map((p) => [Number(p?.id || 0), p]).filter(([id]) => id > 0));
      const comboByRef = new Map(comboRows.map((c) => [String(c.reference || c.ref || "").trim().toUpperCase(), c]));

      const merged = sageRows
        .map((row) => {
          const ref = String(row.AR_Ref ?? row.ref ?? "").trim();
          if (!ref) return null;
          const refKey = ref.toUpperCase();
          const psRef = psByRef.get(refKey) || null;
          const combo = comboByRef.get(refKey) || null;
          const comboProductId = Number(combo?.id_product || 0);
          const psProduct = psRef || (comboProductId > 0 ? psById.get(comboProductId) || null : null);
          const id = Number(psProduct?.id || comboProductId || 0) || null;
          const idDefaultImage = Number(psProduct?.id_default_image || 0) || null;
          const image = id && idDefaultImage ? `${API}/prestashop/image/${id}/${idDefaultImage}` : "";
          const price = parseFloat(String(psProduct?.price ?? combo?.price ?? row.AR_PrixVen ?? 0).replace(",", ".")) || 0;
          return {
            ref,
            id,
            id_default_image: idDefaultImage,
            name: row.AR_Design ?? row.name ?? ref,
            price,
            dimensions: row.dimensions ?? row.AR_Carac01 ?? "",
            image,
          };
        })
        .filter(Boolean);

      setProducts(merged);
      setLoading(false);
      setTimeout(() => searchRef.current?.focus(), 50);
    });
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products.slice(0, 140);
    return products.filter((p) => p.name.toLowerCase().includes(q) || p.ref.toLowerCase().includes(q)).slice(0, 120);
  }, [products, search]);

  return (
    <Modal title="Choisir un produit" onClose={onClose} width={700}>
      <div style={{ marginBottom: 10 }}>
        <Input ref={searchRef} value={search} onChange={setSearch} placeholder={`Rechercher parmi ${products.length} produits...`} />
      </div>
      <div style={{ border: `1px solid ${T.border}`, borderRadius: 10, overflow: "hidden" }}>
        <div style={{ maxHeight: "62vh", overflow: "auto" }}>
          {loading && <div style={{ padding: 26, textAlign: "center", color: T.inkMuted }}>Chargement...</div>}
          {!loading && filtered.length === 0 && <div style={{ padding: 18, textAlign: "center", color: T.inkMuted }}>Aucun resultat</div>}
          {!loading && filtered.map((p) => (
            <button
              key={p.ref}
              onClick={() => { onSelect(p); onClose(); }}
              style={{ width: "100%", border: "none", background: "#fff", padding: "10px 12px", borderBottom: `1px solid ${T.border}`, display: "flex", alignItems: "center", gap: 10, textAlign: "left", cursor: "pointer" }}
            >
              <div style={{ width: 42, height: 42, borderRadius: 8, border: `1px solid ${T.border}`, overflow: "hidden", background: T.bg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                {p.image ? <img src={p.image} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <span style={{ fontSize: 17 }}>PRD</span>}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: T.ink, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.name}</div>
                <div style={{ fontSize: 10, color: T.inkMuted }}>{p.ref}{p.dimensions ? ` · ${p.dimensions}` : ""}</div>
              </div>
              <div style={{ fontSize: 12, fontWeight: 700, color: T.ink }}>{fmtPrice(p.price) || "-"}</div>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function ApiKeysPanel({ onClose }) {
  const [cfg, setCfg] = useState(null);
  const [provider, setProvider] = useState("openai");
  const [openaiInput, setOpenaiInput] = useState("");
  const [geminiInput, setGeminiInput] = useState("");
  const [removebgInput, setRemovebgInput] = useState("");
  const [metricoolInput, setMetricoolInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [testState, setTestState] = useState({ loading: false, status: "", detail: "", testedAt: "" });

  const loadConfig = useCallback(() => {
    fetch(`${API}/template-gen/config`).then((r) => r.json()).then((d) => {
      setCfg(d);
      setProvider(d.provider || "openai");
    }).catch(() => {});
  }, []);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  const save = async () => {
    setSaving(true);
    setMsg("");
    try {
      const body = { provider };
      if (openaiInput.trim()) body.openaiApiKey = openaiInput.trim();
      if (geminiInput.trim()) body.geminiApiKey = geminiInput.trim();
      if (removebgInput.trim()) body.removebgApiKey = removebgInput.trim();
      if (metricoolInput.trim()) body.metricoolApiToken = metricoolInput.trim();

      const r = await fetch(`${API}/template-gen/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || "Erreur configuration");
      setCfg(d);
      setOpenaiInput("");
      setGeminiInput("");
      setRemovebgInput("");
      setMetricoolInput("");
      setMsg("Configuration enregistree.");
    } catch (e) {
      setMsg(`Erreur: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  const testMetricool = async () => {
    setTestState({ loading: true, status: "", detail: "", testedAt: "" });
    try {
      const r = await fetch(`${API}/template-gen/metricool/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ metricoolApiToken: metricoolInput.trim() || undefined }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Test impossible");
      setTestState({ loading: false, status: d.status || "error", detail: d.detail || "", testedAt: d.testedAt || "" });
      loadConfig();
    } catch (e) {
      setTestState({ loading: false, status: "error", detail: e.message, testedAt: new Date().toISOString() });
    }
  };

  const KeyRow = ({ label, hasKey, preview, fromEnv, value, onChange, placeholder, icon }) => (
    <div style={{ background: T.panelRaised, border: `1px solid ${T.border}`, borderRadius: 10, padding: "12px 14px", marginBottom: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: T.ink }}>{icon} {label}</div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Tag label={hasKey ? "Configuree" : "Non configuree"} color={hasKey ? T.green : T.red} />
          {fromEnv && <Tag label=".env" color={T.inkDim} />}
          {preview ? <span style={{ fontSize: 10, color: T.inkMuted, fontFamily: "monospace" }}>{preview}</span> : null}
        </div>
      </div>
      <Input value={value} onChange={onChange} placeholder={hasKey ? "******** (laisser vide pour conserver)" : placeholder} type="password" />
    </div>
  );

  const statusColor = testState.status === "connected" ? T.green : testState.status === "invalid" ? T.orange : T.red;

  return (
    <Modal title="Cles API - Prompt Studio" onClose={onClose} width={620}>
      <Label>Fournisseur IA par defaut</Label>
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        {[{ id: "openai", l: "OpenAI" }, { id: "gemini", l: "Gemini" }].map((opt) => (
          <button key={opt.id} onClick={() => setProvider(opt.id)} style={{ flex: 1, borderRadius: 8, border: `2px solid ${provider === opt.id ? T.blue : T.border}`, background: provider === opt.id ? `${T.blue}14` : "transparent", color: provider === opt.id ? T.blue : T.inkDim, fontWeight: 700, cursor: "pointer", padding: "8px 10px", fontFamily: "inherit", fontSize: 12 }}>{opt.l}</button>
        ))}
      </div>

      <Divider />

      {cfg === null ? <div style={{ padding: 18, textAlign: "center", color: T.inkMuted }}>Chargement...</div> : (
        <>
          <KeyRow label="OpenAI API Key" icon="AI" hasKey={cfg.hasOpenai} preview={cfg.openaiKeyPreview} fromEnv={cfg.openaiFromEnv} value={openaiInput} onChange={setOpenaiInput} placeholder="sk-proj-..." />
          <KeyRow label="Gemini API Key" icon="GM" hasKey={cfg.hasGemini} preview={cfg.geminiKeyPreview} fromEnv={cfg.geminiFromEnv} value={geminiInput} onChange={setGeminiInput} placeholder="AIza..." />
          <KeyRow label="Remove.bg API Key" icon="RB" hasKey={cfg.hasRemovebg} preview={cfg.removebgKeyPreview} fromEnv={cfg.removebgFromEnv} value={removebgInput} onChange={setRemovebgInput} placeholder="remove.bg key" />
          <KeyRow label="Metricool API Token" icon="MT" hasKey={cfg.hasMetricool} preview={cfg.metricoolKeyPreview} fromEnv={cfg.metricoolFromEnv} value={metricoolInput} onChange={setMetricoolInput} placeholder="Metricool token" />

          <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10 }}>
            <Btn small ghost onClick={testMetricool} disabled={testState.loading}>{testState.loading ? "Test..." : "Tester connexion Metricool"}</Btn>
            {testState.status ? <Tag label={testState.status} color={statusColor} /> : null}
            {testState.testedAt ? <span style={{ fontSize: 10, color: T.inkMuted }}>{new Date(testState.testedAt).toLocaleString("fr-FR")}</span> : null}
          </div>
          {testState.detail ? <div style={{ fontSize: 11, color: T.inkDim, background: T.bg, border: `1px solid ${T.border}`, borderRadius: 8, padding: "7px 9px" }}>{testState.detail}</div> : null}
        </>
      )}

      {msg ? <div style={{ marginTop: 10, fontSize: 12, color: msg.startsWith("Erreur") ? T.red : T.green }}>{msg}</div> : null}

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
        <Btn small ghost onClick={onClose}>Fermer</Btn>
        <Btn small primary onClick={save} disabled={saving}>{saving ? "Enregistrement..." : "Enregistrer"}</Btn>
      </div>
    </Modal>
  );
}

function ProposalMockup({ proposal, imageUrl }) {
  const spec = proposal.templateSpec || {};
  const palette = spec.palette || {};
  const cta = spec.ctaStyle || {};
  const leftText = String(spec.layout || "").includes("left");
  return (
    <div style={{
      height: 190,
      borderRadius: 10,
      border: `1px solid ${T.border}`,
      position: "relative",
      overflow: "hidden",
      background: palette.bg || "#f7f3ef",
      display: "flex",
      flexDirection: "column",
      justifyContent: "space-between",
      boxShadow: "0 8px 22px rgba(0,0,0,.08)",
    }}>
      <div style={{ position: "absolute", top: 10, left: 10 }}>
        <Tag label={proposal.title || "Concept"} color={palette.accent || T.blue} />
      </div>
      <div style={{ display: "flex", padding: "34px 12px 0", gap: 10 }}>
        <div style={{ flex: leftText ? 1.1 : 0.9, order: leftText ? 1 : 2 }}>
          <div style={{ fontSize: 16, fontWeight: 800, color: palette.text || "#1f2d3d", lineHeight: 1.15, marginBottom: 4 }}>{proposal.mockupData?.headline || "Nouveau design"}</div>
          <div style={{ fontSize: 10, color: `${palette.text || "#1f2d3d"}B0`, lineHeight: 1.35 }}>{proposal.mockupData?.subline || "Ambiance conseillee pour ce produit."}</div>
        </div>
        <div style={{ flex: leftText ? 0.9 : 1.1, order: leftText ? 2 : 1, borderRadius: 8, overflow: "hidden", background: "rgba(255,255,255,.55)", border: `1px solid ${T.border}` }}>
          {imageUrl ? <img src={imageUrl} alt="mock" style={{ width: "100%", height: 92, objectFit: "cover" }} /> : <div style={{ width: "100%", height: 92, display: "flex", alignItems: "center", justifyContent: "center", color: T.inkMuted, fontSize: 11 }}>Aucune image</div>}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 12px 10px" }}>
        <div style={{ fontSize: 17, fontWeight: 900, color: palette.accent || T.blue }}>{proposal.mockupData?.price || "A partir de 129 900 XPF"}</div>
        <div style={{ borderRadius: 8, padding: "6px 10px", fontSize: 11, fontWeight: 800, color: cta.text || "#fff", background: cta.bg || palette.accent || T.blue }}>{proposal.mockupData?.cta || "Voir l'offre"}</div>
      </div>
    </div>
  );
}

export default function TemplateGeneratorModule() {
  const [step, setStep] = useState("source");
  const [keysOpen, setKeysOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [gallery, setGallery] = useState([]);
  const uploadRef = useRef(null);

  const [state, setState] = useState({
    sourceProduct: null,
    productImages: [],
    briefSimple: {
      goal: "Mettre en avant la conversion",
      tone: "Premium chaleureux",
      channel: "Instagram",
    },
    briefAdvancedOpen: false,
    briefAdvanced: {
      ratio: "4:5",
      palette: "",
      textDensity: "Moyenne",
      cta: "Voir l'offre",
      constraints: "",
    },
    proposals: [],
    selectedProposalId: "",
    prompts: null,
  });

  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const psId = state.sourceProduct?.id;
    if (!psId) {
      setGallery([]);
      return;
    }
    setGalleryLoading(true);
    fetch(`${API}/prestashop/product-gallery/${psId}`)
      .then((r) => r.json())
      .then((d) => {
        const rows = Array.isArray(d?.rows) ? d.rows : [];
        const items = rows.map((img) => ({ id: img.id, url: img.src, label: `Image ${img.id}`, isCustom: false }));
        setGallery(items);
      })
      .catch(() => setGallery([]))
      .finally(() => setGalleryLoading(false));
  }, [state.sourceProduct?.id]);

  const selectedMainImage = state.productImages[0]?.url || state.sourceProduct?.image || "";

  const selectProduct = (product) => {
    setState((s) => ({
      ...s,
      sourceProduct: product,
      productImages: [],
      proposals: [],
      selectedProposalId: "",
      prompts: null,
    }));
  };

  const toggleGalleryImage = (img) => {
    setState((s) => {
      const exists = s.productImages.some((x) => x.url === img.url);
      const next = exists ? s.productImages.filter((x) => x.url !== img.url) : [...s.productImages, img];
      return { ...s, productImages: next };
    });
  };

  const uploadCustomImages = async (files) => {
    const list = Array.from(files || []).filter((f) => f.type.startsWith("image/"));
    if (!list.length) return;
    const created = [];
    for (const file of list) {
      const b64 = await fileToBase64(file);
      const url = URL.createObjectURL(file);
      created.push({ id: `custom-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`, url, label: file.name, base64: b64, mime: file.type, isCustom: true });
    }
    setGallery((g) => [...created, ...g]);
    setState((s) => ({ ...s, productImages: [...s.productImages, ...created] }));
  };

  const canGenerateProposals = Boolean(state.sourceProduct) && state.productImages.length > 0;

  const generateProposals = async () => {
    if (!canGenerateProposals) return;
    setBusy("proposals");
    setError("");
    try {
      const imageUrls = state.productImages.map((img) => img.url).filter(Boolean);
      const payload = {
        product: state.sourceProduct,
        imageUrls,
        briefSimple: state.briefSimple,
        briefAdvanced: state.briefAdvancedOpen ? state.briefAdvanced : {},
        constraints: state.briefAdvancedOpen ? { constraints: state.briefAdvanced.constraints || "" } : {},
      };
      const r = await fetch(`${API}/template-gen/generate-template-proposals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || "Generation impossible");
      const proposals = Array.isArray(d.proposals) ? d.proposals.slice(0, 6) : [];
      setState((s) => ({
        ...s,
        proposals,
        selectedProposalId: proposals[0]?.id || "",
        prompts: null,
      }));
      setStep("proposals");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  const generatePrompts = async () => {
    const proposal = state.proposals.find((p) => p.id === state.selectedProposalId);
    if (!proposal) return;
    setBusy("prompts");
    setError("");
    try {
      const r = await fetch(`${API}/template-gen/generate-prompts-from-proposal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          proposalObject: proposal,
          product: state.sourceProduct,
          imageUrls: state.productImages.map((img) => img.url).filter(Boolean),
          brief: {
            simple: state.briefSimple,
            advanced: state.briefAdvancedOpen ? state.briefAdvanced : {},
          },
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || "Generation prompts impossible");
      setState((s) => ({ ...s, prompts: d.prompts || null }));
      setStep("prompts");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  const copyPrompt = async (text) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // no-op
    }
  };

  return (
    <div className="hm-tg" style={{ display: "flex", flexDirection: "column", height: "100%", background: T.bg, color: T.ink, fontFamily: "'Outfit','Segoe UI',sans-serif", fontSize: 13 }}>
      <style>{`
        @media (max-width: 860px){
          /* Téléphone : une seule colonne, rien ne sort de l'écran. */
          .hm-tg [style*="grid-template-columns: 340px"],
          .hm-tg [style*="grid-template-columns: 1fr 1fr"],
          .hm-tg [style*="minmax(290px"]{grid-template-columns:minmax(0,1fr)!important}
          .hm-tg [style*="display: grid"]>*{min-width:0}
          .hm-tg-head{padding:0 12px!important}
          .hm-tg-body{padding:12px!important}
          .hm-tg input:not([type=checkbox]):not([type=radio]),.hm-tg select,.hm-tg textarea{font-size:16px!important;max-width:100%}
        }
      `}</style>
      <div className="hm-tg-head" style={{ background: T.panel, borderBottom: `1px solid ${T.border}`, padding: "0 22px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 0 0" }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 800 }}>Prompt Studio</div>
            <div style={{ fontSize: 10, color: T.inkMuted }}>Images produit + brief to 6 propositions to prompts ChatGPT / Claude / Gemini</div>
          </div>
          <Btn small ghost onClick={() => setKeysOpen(true)}>Cles API</Btn>
        </div>
        <StepBar current={step} onGo={setStep} />
      </div>

      <div className="hm-tg-body" style={{ flex: 1, overflow: "auto", padding: 18 }}>
        {error ? <div style={{ marginBottom: 12, background: `${T.red}15`, color: T.red, border: `1px solid ${T.red}44`, borderRadius: 8, padding: "8px 10px", fontSize: 12 }}>{error}</div> : null}

        {step === "source" && (
          <div style={{ display: "grid", gridTemplateColumns: "340px 1fr", gap: 14 }}>
            <div style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 12, padding: 14 }}>
              <Label>Produit</Label>
              {state.sourceProduct ? (
                <div style={{ border: `1px solid ${T.border}`, borderRadius: 10, padding: 10, display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <div style={{ width: 50, height: 50, borderRadius: 8, overflow: "hidden", border: `1px solid ${T.border}`, background: T.bg, flexShrink: 0 }}>
                    {state.sourceProduct.image ? <img src={state.sourceProduct.image} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : null}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{state.sourceProduct.name}</div>
                    <div style={{ fontSize: 10, color: T.inkMuted }}>{state.sourceProduct.ref} · {fmtPrice(state.sourceProduct.price) || "-"}</div>
                  </div>
                </div>
              ) : <div style={{ fontSize: 11, color: T.inkMuted, marginBottom: 8 }}>Aucun produit selectionne.</div>}
              <Btn small ghost onClick={() => setPickerOpen(true)}>{state.sourceProduct ? "Changer produit" : "Choisir produit"}</Btn>

              <Divider />
              <Label>Images selectionnees</Label>
              <div style={{ fontSize: 11, color: T.inkMuted, marginBottom: 8 }}>{state.productImages.length} image(s)</div>
              {state.productImages.length === 0 ? <div style={{ fontSize: 11, color: T.inkMuted }}>Selectionne au moins une image dans la galerie.</div> : (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
                  {state.productImages.map((img) => (
                    <img key={img.id || img.url} src={img.url} alt="" style={{ width: "100%", height: 62, objectFit: "cover", borderRadius: 6, border: `1px solid ${T.border}` }} />
                  ))}
                </div>
              )}

              <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
                <input ref={uploadRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={(e) => uploadCustomImages(e.target.files)} />
                <Btn small ghost onClick={() => uploadRef.current?.click()}>Ajouter images</Btn>
              </div>
            </div>

            <div style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 12, padding: 14, display: "flex", flexDirection: "column" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                <Label>Galerie produit</Label>
                {galleryLoading ? <Tag label="Chargement" color={T.orange} /> : null}
              </div>
              {!galleryLoading && gallery.length === 0 && <div style={{ color: T.inkMuted, fontSize: 12 }}>Aucune image disponible. Ajoute des images manuellement.</div>}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 8 }}>
                {gallery.map((img) => {
                  const selected = state.productImages.some((x) => x.url === img.url);
                  return (
                    <button key={img.id || img.url} onClick={() => toggleGalleryImage(img)} style={{ border: `2px solid ${selected ? T.blue : T.border}`, borderRadius: 8, overflow: "hidden", padding: 0, background: "#fff", cursor: "pointer", position: "relative" }}>
                      <img src={img.url} alt={img.label} style={{ width: "100%", height: 92, objectFit: "cover", display: "block" }} />
                      <div style={{ padding: "5px 6px", fontSize: 10, color: T.inkMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{img.label || "Image"}</div>
                      {selected ? <div style={{ position: "absolute", right: 6, top: 6, width: 16, height: 16, borderRadius: "50%", background: T.blue, color: "#fff", fontSize: 10, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>✓</div> : null}
                    </button>
                  );
                })}
              </div>

              <div style={{ marginTop: "auto", paddingTop: 12, display: "flex", justifyContent: "flex-end" }}>
                <Btn primary disabled={!canGenerateProposals} onClick={() => setStep("brief")}>Continuer vers brief</Btn>
              </div>
            </div>
          </div>
        )}

        {step === "brief" && (
          <div style={{ maxWidth: 900, margin: "0 auto", background: T.panel, border: `1px solid ${T.border}`, borderRadius: 12, padding: 16 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 12 }}>
              <div>
                <Label>Objectif</Label>
                <Input value={state.briefSimple.goal} onChange={(v) => setState((s) => ({ ...s, briefSimple: { ...s.briefSimple, goal: v } }))} placeholder="Ex: Booster les ventes de la nouvelle collection" />
              </div>
              <div>
                <Label>Canal</Label>
                <select value={state.briefSimple.channel} onChange={(e) => setState((s) => ({ ...s, briefSimple: { ...s.briefSimple, channel: e.target.value } }))} style={{ width: "100%", padding: "8px 10px", border: `1px solid ${T.border}`, borderRadius: 8, fontSize: 13, background: T.panelRaised, color: T.ink, fontFamily: "inherit" }}>
                  {CHANNEL_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </div>

            <div style={{ marginBottom: 12 }}>
              <Label>Ton</Label>
              <select value={state.briefSimple.tone} onChange={(e) => setState((s) => ({ ...s, briefSimple: { ...s.briefSimple, tone: e.target.value } }))} style={{ width: "100%", padding: "8px 10px", border: `1px solid ${T.border}`, borderRadius: 8, fontSize: 13, background: T.panelRaised, color: T.ink, fontFamily: "inherit" }}>
                {TONE_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>

            <button onClick={() => setState((s) => ({ ...s, briefAdvancedOpen: !s.briefAdvancedOpen }))} style={{ border: "none", background: "transparent", cursor: "pointer", color: T.blue, fontWeight: 700, padding: 0, marginBottom: 10 }}>
              {state.briefAdvancedOpen ? "Masquer options avancees" : "Afficher options avancees"}
            </button>

            {state.briefAdvancedOpen && (
              <div style={{ border: `1px solid ${T.border}`, borderRadius: 10, padding: 12, background: T.panelRaised }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div>
                    <Label>Ratio cible</Label>
                    <Input value={state.briefAdvanced.ratio} onChange={(v) => setState((s) => ({ ...s, briefAdvanced: { ...s.briefAdvanced, ratio: v } }))} placeholder="4:5 / 1:1 / 9:16" />
                  </div>
                  <div>
                    <Label>Densite texte</Label>
                    <select value={state.briefAdvanced.textDensity} onChange={(e) => setState((s) => ({ ...s, briefAdvanced: { ...s.briefAdvanced, textDensity: e.target.value } }))} style={{ width: "100%", padding: "8px 10px", border: `1px solid ${T.border}`, borderRadius: 8, fontSize: 13, background: "#fff", color: T.ink, fontFamily: "inherit" }}>
                      <option value="Faible">Faible</option>
                      <option value="Moyenne">Moyenne</option>
                      <option value="Forte">Forte</option>
                    </select>
                  </div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 10 }}>
                  <div>
                    <Label>Palette souhaitee</Label>
                    <Input value={state.briefAdvanced.palette} onChange={(v) => setState((s) => ({ ...s, briefAdvanced: { ...s.briefAdvanced, palette: v } }))} placeholder="Ex: beige, sable, vert olive" />
                  </div>
                  <div>
                    <Label>CTA prefere</Label>
                    <Input value={state.briefAdvanced.cta} onChange={(v) => setState((s) => ({ ...s, briefAdvanced: { ...s.briefAdvanced, cta: v } }))} placeholder="Ex: Decouvrir l'offre" />
                  </div>
                </div>
                <div style={{ marginTop: 10 }}>
                  <Label>Contraintes</Label>
                  <TextArea value={state.briefAdvanced.constraints} onChange={(v) => setState((s) => ({ ...s, briefAdvanced: { ...s.briefAdvanced, constraints: v } }))} placeholder="Ex: laisser de l'espace en haut a droite, eviter style trop sombre" rows={3} />
                </div>
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "space-between", marginTop: 14 }}>
              <Btn ghost onClick={() => setStep("source")}>Retour</Btn>
              <Btn primary onClick={generateProposals} disabled={!canGenerateProposals || busy === "proposals"}>{busy === "proposals" ? "Generation..." : "Generer 6 propositions"}</Btn>
            </div>
          </div>
        )}

        {step === "proposals" && (
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>6 propositions de templates</div>
              <div style={{ display: "flex", gap: 8 }}>
                <Btn small ghost onClick={() => setStep("brief")}>Modifier brief</Btn>
                <Btn small ghost onClick={generateProposals} disabled={busy === "proposals"}>{busy === "proposals" ? "Regeneration..." : "Regenerer"}</Btn>
              </div>
            </div>

            {state.proposals.length === 0 ? (
              <div style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 10, padding: 16, color: T.inkMuted }}>Aucune proposition. Genere d'abord depuis l'etape Brief.</div>
            ) : (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))", gap: 12 }}>
                  {state.proposals.map((p) => {
                    const selected = state.selectedProposalId === p.id;
                    return (
                      <button key={p.id} onClick={() => setState((s) => ({ ...s, selectedProposalId: p.id }))} style={{ textAlign: "left", border: `2px solid ${selected ? T.blue : T.border}`, background: T.panel, borderRadius: 12, padding: 10, cursor: "pointer" }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                          <div style={{ fontSize: 12, fontWeight: 800, color: T.ink }}>{p.title}</div>
                          {selected ? <Tag label="Selection" color={T.blue} /> : null}
                        </div>
                        <ProposalMockup proposal={p} imageUrl={selectedMainImage} />
                        <div style={{ marginTop: 8, fontSize: 11, color: T.inkDim, lineHeight: 1.45 }}>{p.rationale}</div>
                        <div style={{ marginTop: 7, display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <Tag label={p.templateSpec?.layout || "layout"} color={T.inkDim} />
                          <Tag label={p.templateSpec?.visualStyle || "style"} color={T.orange} />
                          <Tag label={p.templateSpec?.ratio || "ratio"} color={T.green} />
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div style={{ marginTop: 14, display: "flex", justifyContent: "space-between" }}>
                  <Btn ghost onClick={() => setStep("brief")}>Retour</Btn>
                  <Btn primary onClick={generatePrompts} disabled={!state.selectedProposalId || busy === "prompts"}>{busy === "prompts" ? "Generation prompts..." : "Generer prompts"}</Btn>
                </div>
              </>
            )}
          </div>
        )}

        {step === "prompts" && (
          <div style={{ maxWidth: 1100, margin: "0 auto" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>Prompts prets a coller</div>
              <Btn small ghost onClick={() => setStep("proposals")}>Retour propositions</Btn>
            </div>

            {!state.prompts ? (
              <div style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 10, padding: 14, color: T.inkMuted }}>Aucun prompt genere.</div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 10 }}>
                {[
                  { id: "chatgpt", label: "ChatGPT" },
                  { id: "claude", label: "Claude" },
                  { id: "gemini", label: "Gemini" },
                ].map((entry) => {
                  const value = state.prompts?.[entry.id] || "";
                  return (
                    <div key={entry.id} style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 10, overflow: "hidden" }}>
                      <div style={{ padding: "8px 10px", borderBottom: `1px solid ${T.border}`, display: "flex", alignItems: "center", justifyContent: "space-between", background: T.panelRaised }}>
                        <div style={{ fontWeight: 700, fontSize: 12 }}>{entry.label}</div>
                        <Btn small ghost onClick={() => copyPrompt(value)}>Copier</Btn>
                      </div>
                      <pre style={{ margin: 0, padding: 12, whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 12, lineHeight: 1.55, color: T.ink, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", maxHeight: 260, overflow: "auto" }}>{value}</pre>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {pickerOpen && <ProductPickerModal onClose={() => setPickerOpen(false)} onSelect={selectProduct} />}
      {keysOpen && <ApiKeysPanel onClose={() => setKeysOpen(false)} />}
    </div>
  );
}
