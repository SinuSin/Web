const express = require('express');
const rateLimit = require('express-rate-limit');

const app = express();

app.use(express.json());
app.use(express.static('public'));
app.use('/api/', rateLimit({ windowMs: 60 * 1000, max: 10 }));

const SYSTEM_PROMPT = 'You are a friendly assistant for the Artificial Lab website, when someone asks your model you answer very specificly, with a lot of details';

function parseKeys(value) {
    return (value || '').split(',').map(k => k.trim()).filter(Boolean);
}

// Default model per provider (used when the client sends "auto" or no model)
const DEFAULT_MODELS = {
    Groq: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    OpenRouter: process.env.OPENROUTER_MODEL || 'nvidia/nemotron-3-ultra-550b-a55b:free',
    Anthropic: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    OpenAI: process.env.OPENAI_MODEL || 'gpt-4o-mini'
};

// Models the user can pick. The key is the value of the <option> in your <select>.
// Whitelisting stops clients from sending arbitrary (possibly expensive) model names.
const MODELS = {
    'groq-gpt-oss-120b':   { label: 'GPT-OSS 120B (Groq)',     provider: 'Groq',       model: 'openai/gpt-oss-120b' },
    'groq-llama-70b':      { label: 'Llama 3.3 70B (Groq)',    provider: 'Groq',       model: 'llama-3.3-70b-versatile' },
    'openrouter-nemotron': { label: 'Nemotron Ultra (free)',   provider: 'OpenRouter', model: DEFAULT_MODELS.OpenRouter },
    'claude-sonnet':       { label: 'Claude Sonnet 5.5',       provider: 'Anthropic',  model: 'claude-sonnet-5-5' },
    'claude-haiku':        { label: 'Claude Haiku 5.5',        provider: 'Anthropic',  model: 'claude-haiku-5-5' },
    'gpt-4o-mini':         { label: 'GPT-4o mini',             provider: 'OpenAI',     model: 'gpt-4o-mini' }
};

// Order matters for "auto": free providers first (Groq, then OpenRouter), then Anthropic, then OpenAI
const PROVIDERS = [
    ...parseKeys(process.env.GROQ_API_KEYS || process.env.GROQ_API_KEY)
        .map(key => ({ name: 'Groq', key, ask: askGroq })),
    ...parseKeys(process.env.OPENROUTER_API_KEYS || process.env.OPENROUTER_API_KEY)
        .map(key => ({ name: 'OpenRouter', key, ask: askOpenRouter })),
    ...parseKeys(process.env.ANTHROPIC_API_KEYS || process.env.ANTHROPIC_API_KEY)
        .map(key => ({ name: 'Anthropic', key, ask: askAnthropic })),
    ...parseKeys(process.env.OPENAI_API_KEYS || process.env.OPENAI_API_KEY)
        .map(key => ({ name: 'OpenAI', key, ask: askOpenAI }))
];

console.log('Keys loaded:', PROVIDERS.length);

const cooldown = new Map();

async function askGroq(key, messages, model) {
    const body = {
        model,
        max_completion_tokens: 1000,
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages]
    };

    if (model.startsWith('openai/gpt-oss')) {
        body.reasoning_effort = 'low';
        body.include_reasoning = false;
    }

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify(body)
    });
    const data = await response.json();

    if (!response.ok) {
        return {
            ok: false,
            status: response.status,
            message: data.error?.message || '',
            code: data.error?.code
        };
    }

    return { ok: true, reply: data.choices?.[0]?.message?.content || '' };
}

async function askOpenRouter(key, messages, model) {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
            model,
            max_tokens: 2000,
            reasoning: { effort: 'low', exclude: true },
            messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages]
        }),
        signal: AbortSignal.timeout(90 * 1000)
    });
    const data = await response.json();

    const error = data.error || data.choices?.[0]?.error;

    if (!response.ok || error) {
        const status = response.ok ? Number(error?.code) || 502 : response.status;
        return {
            ok: false,
            status,
            message: error?.message || '',
            code: status === 402 ? 'no_credit' : error?.code
        };
    }

    const reply = data.choices?.[0]?.message?.content;
    if (!reply) return { ok: false, status: 502, message: 'Empty reply' };

    return { ok: true, reply };
}

async function askAnthropic(key, messages, model) {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-api-key': key,
            'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
            model,
            max_tokens: 1000,
            system: SYSTEM_PROMPT,
            messages
        })
    });
    const data = await response.json();

    if (!response.ok) {
        return {
            ok: false,
            status: response.status,
            message: data.error?.message || '',
            code: /credit balance/i.test(data.error?.message || '') ? 'no_credit' : data.error?.type
        };
    }

    const reply = data.content
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('');
    return { ok: true, reply };
}

async function askOpenAI(key, messages, model) {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
            model,
            max_completion_tokens: 1000,
            messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages]
        })
    });
    const data = await response.json();

    if (!response.ok) {
        return {
            ok: false,
            status: response.status,
            message: data.error?.message || '',
            code: data.error?.code === 'insufficient_quota' ? 'no_credit' : data.error?.code
        };
    }

    return { ok: true, reply: data.choices?.[0]?.message?.content || '' };
}

// Also accept short names / provider names, case-insensitive, so older <select> values still work
const ALIASES = {
    openai: 'gpt-4o-mini',
    groq: 'groq-gpt-oss-120b',
    grok: 'groq-gpt-oss-120b',
    openrouter: 'openrouter-nemotron',
    nemotron: 'openrouter-nemotron',
    claude: 'claude-sonnet',
    anthropic: 'claude-sonnet'
};

function resolveModel(modelId) {
    if (!modelId || modelId === 'auto') return null;
    return MODELS[modelId] || MODELS[ALIASES[String(modelId).toLowerCase()]] || null;
}

// modelId: a key of MODELS, or "auto"/undefined to use every provider in order with its default model
async function callAI(messages, modelId) {
    if (PROVIDERS.length === 0) throw new Error('No keys loaded, check your .env file');

    const selected = resolveModel(modelId);

    if (modelId && modelId !== 'auto' && !selected) {
        const err = new Error('Unknown model: ' + modelId);
        err.status = 400;
        throw err;
    }

    // A selected model only runs on its own provider's keys (falling back to a
    // different provider would silently answer with a different model).
    const candidates = selected
        ? PROVIDERS.filter(p => p.name === selected.provider)
        : PROVIDERS;

    if (selected && candidates.length === 0) {
        const err = new Error(`No ${selected.provider} API key configured for "${selected.label}"`);
        err.status = 400;
        throw err;
    }

    const now = Date.now();
    const available = candidates.filter(p => (cooldown.get(p.key) || 0) < now);
    let lastError = '';

    for (const p of available) {
        const label = `${p.name} #${PROVIDERS.indexOf(p) + 1}`;
        const model = selected ? selected.model : DEFAULT_MODELS[p.name];
        let result;

        try {
            result = await p.ask(p.key, messages, model);
        } catch (err) {
            lastError = `${label}: ${err.message}`;
            console.log(`${label}: network error, trying next`);
            continue;
        }

        if (result.ok) return result.reply;

        lastError = `${label} ${result.status}: ${result.message}`;

        if (result.code === 'no_credit' || result.status === 401 || result.status === 403) {
            cooldown.set(p.key, Date.now() + 60 * 60 * 1000);
            console.log(`${label}: unavailable (${result.status}), trying next`);
            continue;
        }
        if (result.status === 429) {
            cooldown.set(p.key, Date.now() + 60 * 1000);
            console.log(`${label}: rate limit, trying next`);
            continue;
        }
        if ([404, 408, 413].includes(result.status) || result.status >= 500) {
            // model removed, timeout, request too big, or provider is down
            console.log(`${label}: failed (${result.status}), trying next`);
            continue;
        }

        throw new Error(result.message || `API error ${result.status}`);
    }

    throw new Error('All keys unavailable. Last error: ' + (lastError || 'all keys are cooling down'));
}

// Lets the frontend build the <select> from only the models that have a key configured
app.get('/api/models', (req, res) => {
    const activeProviders = new Set(PROVIDERS.map(p => p.name));
    const models = Object.entries(MODELS)
        .filter(([, m]) => activeProviders.has(m.provider))
        .map(([id, m]) => ({ id, label: m.label }));
    res.json({ models });
});

app.post('/api/chat', async (req, res) => {
    try {
        let { messages, model } = req.body;

        if (!Array.isArray(messages) || messages.length === 0) {
            return res.status(400).json({ error: 'No messages' });
        }
        messages = messages.slice(-20);

        const reply = await callAI(messages, model);
        res.json({ reply });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

app.listen(3000, () => console.log('Open http://localhost:3000'));