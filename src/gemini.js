const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

function isVisionCapableModel(model) {
  const id = (model.name || '').replace(/^models\//, '').toLowerCase();
  const methods = model.supportedGenerationMethods || [];

  if (!methods.includes('generateContent')) return false;
  if (!id.startsWith('gemini-')) return false;

  // Escludi esplicitamente gemini-2.5-flash
  if (id === 'gemini-2.5-flash' || id.startsWith('gemini-2.5-flash-0') || id === 'gemini-2.5-flash-latest') {
    return false;
  }

  // Escludi modelli solo testo, embedding, audio/tts, video o specializzati non-vision
  const excludedTokens = [
    'embedding',
    'aqa',
    'imagen',
    'veo',
    'tts',
    'native-audio',
    'audio',
    'robotics',
    'computer-use',
    'gemini-1.0',
    'gemini-pro'
  ];
  if (excludedTokens.some((tok) => id.includes(tok))) return false;

  return true;
}

function parseVersionNumber(id) {
  const match = id.match(/gemini-(\d+(?:\.\d+)?)/i);
  return match ? parseFloat(match[1]) : 0;
}

function sortVisionModels(models) {
  return [...models].sort((a, b) => {
    const aFlash = a.id.includes('flash') ? 1 : 0;
    const bFlash = b.id.includes('flash') ? 1 : 0;
    if (aFlash !== bFlash) return bFlash - aFlash;

    const aVer = parseVersionNumber(a.id);
    const bVer = parseVersionNumber(b.id);
    if (aVer !== bVer) return bVer - aVer;

    if (a.id === DEFAULT_MODEL) return -1;
    if (b.id === DEFAULT_MODEL) return 1;

    const aLite = a.id.includes('lite') ? 1 : 0;
    const bLite = b.id.includes('lite') ? 1 : 0;
    if (aLite !== bLite) return bLite - aLite;

    return a.id.localeCompare(b.id);
  });
}

async function listVisionModels(apiKey) {
  const key = (apiKey || '').trim();
  if (!key) {
    throw new Error('Inserisci prima la tua Gemini API key.');
  }

  const url = `${GEMINI_API_BASE}?key=${encodeURIComponent(key)}&pageSize=100`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(toFriendlyError(res.status, text));
    }

    const data = JSON.parse(text);
    const rawModels = Array.isArray(data.models) ? data.models : [];

    const filtered = rawModels
      .filter(isVisionCapableModel)
      .map((m) => {
        const id = m.name.replace(/^models\//, '');
        const display = (m.displayName || id).trim();
        const label = display.toLowerCase() === id.toLowerCase() ? id : `${display} (${id})`;
        return { id, label };
      });

    return sortVisionModels(filtered);
  } catch (err) {
    if (err.message && (err.message.includes('API key') || err.message.includes('internet') || err.message.includes('limite'))) {
      throw err;
    }
    throw new Error(toFriendlyError(0, '', err));
  } finally {
    clearTimeout(timer);
  }
}

function buildPrompt(mode) {
  const baseRules = `Sei QuickAnswer, un assistente allo studio preciso e affidabile. Osserva attentamente lo screenshot della finestra attiva dell'utente e individua la domanda mostrata sullo schermo.

LINGUA OBBLIGATORIA:
- Rispondi SEMPRE in italiano, anche se la domanda nello screenshot è scritta in inglese o in un'altra lingua (puoi mantenere eventuali termini tecnici o il testo esatto dell'opzione se necessario per chiarezza, ma la tua risposta e ogni spiegazione devono essere in italiano).

Tipi di domande supportati (gestiscili tutti con precisione):
1. Scelta multipla con lettere (A, B, C, D...), numeri (1, 2, 3...) o numeri romani (I, II, III, IV...).
2. Seleziona tutte le risposte corrette (risposte multiple).
3. Vero / Falso.
4. Completamento (spazio vuoto singolo).
5. Completamento multiplo (rispondi a ogni spazio vuoto in ordine).
6. Domande di abbinamento (abbina ogni elemento usando le etichette esatte mostrate sullo schermo).

REGOLE FONDAMENTALI:
- Usa SEMPRE esattamente lo stesso stile di etichettatura mostrato nello screenshot (es. se le opzioni sono 1, 2, 3 usa 1/2/3; se sono numeri romani I, II, III usa I/II/III; se sono lettere a, b, c o A, B, C rispetta quello stile).
- Se sullo schermo sono visibili più domande, rispondi alla domanda principale o più evidente.
- Se nello screenshot non è visibile alcuna domanda, rispondi esattamente con: "Nessuna domanda trovata sullo schermo."`;

  switch (mode) {
    case 'letter':
      return `${baseRules}

FORMATO DI RISPOSTA (Solo lettera):
Restituisci SOLO l'etichetta corretta (o il valore breve per completamenti/abbinamenti), senza parole o punteggiatura extra.
Esempi:
- Scelta singola: "B" oppure "III" oppure "2"
- Seleziona tutte le corrette: "A, C"
- Vero/Falso: "Vero" (o "Falso")
- Completamento: "mitocondri"
- Completamenti multipli: "1) osmosi, 2) diffusione"
- Abbinamento: "1-C, 2-A, 3-B"`;

    case 'choice':
      return `${baseRules}

FORMATO DI RISPOSTA (Scelta):
Restituisci SOLO l'etichetta corretta E il testo dell'opzione (oppure la risposta sintetica per completamenti/abbinamenti) su una sola riga breve, in italiano. Nessuna spiegazione.
Esempi:
- "B) Mitocondri"
- "A) Nucleo, C) Ribosoma"
- "Vero"
- "1) osmosi, 2) diffusione"
- "1-C (Mitocondri), 2-A (Nucleo)"`;

    case 'short':
      return `${baseRules}

FORMATO DI RISPOSTA (Spiegazione breve):
Restituisci in italiano la risposta seguita da una breve spiegazione di 1 frase sul perché è corretta. Mantienila sintetica per entrare in un piccolo popup nell'angolo.
Esempio:
"B - Mitocondri, la centrale energetica della cellula che produce ATP tramite la respirazione cellulare."`;

    case 'detailed':
      return `${baseRules}

FORMATO DI RISPOSTA (Dettagliata):
Riga 1: scrivi chiaramente la risposta finale (es. "B) Mitocondri").
Poi scrivi sempre in italiano:
- Il ragionamento completo che spiega perché la risposta corretta è giusta.
- Perché ciascuna delle altre opzioni è sbagliata (per scelta multipla / abbinamenti / vero-falso).
Usa una formattazione pulita con testo semplice e brevi paragrafi o elenchi puntati.`;

    default:
      return `${baseRules}\n\nDai la risposta corretta in modo sintetico e in italiano.`;
  }
}

function toFriendlyError(status, bodyText, err) {
  if (err) {
    const msg = (err.message || '').toLowerCase();
    if (
      msg.includes('fetch failed') ||
      msg.includes('enotfound') ||
      msg.includes('econnrefused') ||
      msg.includes('network') ||
      msg.includes('etimedout')
    ) {
      return 'Nessuna connessione internet. Controlla la rete e riprova.';
    }
    if (msg.includes('aborted') || msg.includes('timeout')) {
      return 'Richiesta scaduta. Riprova tra poco.';
    }
  }

  let apiMsg = '';
  try {
    const parsed = JSON.parse(bodyText);
    apiMsg = parsed?.error?.message || '';
  } catch {
    apiMsg = bodyText || '';
  }
  const lower = apiMsg.toLowerCase();

  if (status === 400 && (lower.includes('api key') || lower.includes('api_key_invalid'))) {
    return 'API key Gemini non valida. Controllala nelle Impostazioni.';
  }
  if (status === 401 || status === 403) {
    return 'API key Gemini rifiutata. Verifica la tua chiave nelle Impostazioni.';
  }
  if (status === 404) {
    return 'Il modello selezionato non è disponibile. Selezionane un altro nelle Impostazioni.';
  }
  if (status === 429) {
    return 'Limite di richieste Gemini raggiunto. Attendi qualche secondo e riprova.';
  }
  if (status >= 500) {
    return 'I server di Google Gemini sono temporaneamente occupati. Riprova tra un momento.';
  }
  if (apiMsg) {
    return `Errore Gemini: ${apiMsg}`;
  }
  return `Errore imprevisto (HTTP ${status || 'sconosciuto'}). Riprova.`;
}

async function testConnection(apiKey, model) {
  const key = (apiKey || '').trim();
  if (!key) {
    throw new Error('Incolla prima la tua Gemini API key.');
  }

  const targetModel = !model || model === 'gemini-2.5-flash' ? DEFAULT_MODEL : model;
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(key)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: 'Rispondi con OK.' }] }],
        generationConfig: { maxOutputTokens: 10, temperature: 0 }
      })
    });

    const text = await res.text();
    if (!res.ok) {
      throw new Error(toFriendlyError(res.status, text));
    }
    return { ok: true, message: `Connesso a ${targetModel} con successo!` };
  } catch (err) {
    if (
      err.message &&
      (err.message.includes('API key') ||
        err.message.includes('internet') ||
        err.message.includes('Limite') ||
        err.message.includes('modello') ||
        err.message.includes('Errore'))
    ) {
      throw err;
    }
    throw new Error(toFriendlyError(0, '', err));
  } finally {
    clearTimeout(timer);
  }
}

async function callGenerateContent(apiKey, model, imageBase64, mode) {
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: buildPrompt(mode) },
              {
                inline_data: {
                  mime_type: 'image/png',
                  data: imageBase64
                }
              }
            ]
          }
        ],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: mode === 'detailed' ? 1200 : 250
        }
      })
    });

    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } finally {
    clearTimeout(timer);
  }
}

async function answerScreenshot({ apiKey, model, imageBase64, mode, onModelFallback }) {
  const key = (apiKey || '').trim();
  if (!key) {
    throw new Error('Nessuna Gemini API key impostata. Apri Impostazioni per incollare la tua chiave gratuita.');
  }

  let activeModel = !model || model === 'gemini-2.5-flash' ? DEFAULT_MODEL : model;

  try {
    let result = await callGenerateContent(key, activeModel, imageBase64, mode);

    // Se il modello salvato non è più disponibile (404), passa automaticamente al default o al primo modello vision disponibile
    if (!result.ok && result.status === 404) {
      const available = await listVisionModels(key);
      if (available.length > 0) {
        const hasDefault = available.some((m) => m.id === DEFAULT_MODEL);
        const fallbackModel = hasDefault ? DEFAULT_MODEL : available[0].id;
        if (fallbackModel !== activeModel) {
          activeModel = fallbackModel;
          if (typeof onModelFallback === 'function') {
            onModelFallback(activeModel);
          }
          result = await callGenerateContent(key, activeModel, imageBase64, mode);
        }
      }
    }

    if (!result.ok) {
      throw new Error(toFriendlyError(result.status, result.text));
    }

    const data = JSON.parse(result.text);
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const output = parts.map((p) => p.text || '').join('').trim();

    if (!output) {
      throw new Error('Gemini ha restituito una risposta vuota. Riprova.');
    }

    return { output, usedModel: activeModel };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('Richiesta scaduta. Controlla la connessione internet e riprova.');
    }
    if (
      err.message &&
      (err.message.includes('API key') ||
        err.message.includes('internet') ||
        err.message.includes('Limite') ||
        err.message.includes('modello') ||
        err.message.includes('Errore') ||
        err.message.includes('risposta vuota') ||
        err.message.includes('Richiesta scaduta'))
    ) {
      throw err;
    }
    throw new Error(toFriendlyError(0, '', err));
  }
}

module.exports = {
  DEFAULT_MODEL,
  listVisionModels,
  testConnection,
  answerScreenshot
};
