const menu = document.querySelector('#mobile-menu');
const menuLinks = document.querySelector('.navbar__menu');

const chatHistory = [];

const messages = document.querySelector('#messages');
const input = document.querySelector('#message-input');
const sendBtn = document.querySelector('#send-btn');
const modelSelected = document.querySelector('#model-select');

input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = input.scrollHeight + border + 'px';
});

function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderMarkdownWithMath(text) {
    const mathBlocks = [];

    const hidden = text.replace(
        /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)/g,
        (match) => {
            mathBlocks.push(match);
            return `@@MATH${mathBlocks.length - 1}@@`;
        }
    );

    const safeHtml = DOMPurify.sanitize(marked.parse(hidden));

    return safeHtml.replace(/@@MATH(\d+)@@/g, (_, i) => escapeHtml(mathBlocks[i]));
}

function addMessage(text, who) {
    const msg = document.createElement('div');
    msg.className = 'message message--' + who;

    if (who === 'ai') {
        msg.innerHTML = renderMarkdownWithMath(text);

        renderMathInElement(msg, {
            delimiters: [
                { left: '$$', right: '$$', display: true },
                { left: '\\[', right: '\\]', display: true },
                { left: '\\(', right: '\\)', display: false }
            ],
            throwOnError: false
        });
    } else {
        msg.textContent = text;
    }

    messages.appendChild(msg);
    messages.scrollTop = messages.scrollHeight;

    return msg;
}

async function sendMessage() {
    const text = input.value.trim();
    if (!text) return;

    addMessage(text, 'user');
    chatHistory.push({ role: 'user', content: text });

    input.value = '';
    input.style.height = 'auto';
    sendBtn.disabled = true;

    const loading = addMessage('...', 'ai');

    try {
        const res = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ messages: chatHistory, model: modelSelected.value })
        });

        const data = await res.json();

        if (!res.ok) {
            throw new Error(data.error || 'Server error');
        }

        loading.remove();
        addMessage(data.reply, 'ai');
        chatHistory.push({ role: 'assistant', content: data.reply });

    } catch (err) {
        loading.textContent = 'Error: ' + err.message;
        chatHistory.pop();

    } finally {
        sendBtn.disabled = false;
        messages.scrollTop = messages.scrollHeight;
    }
}

sendBtn.addEventListener('click', sendMessage);

input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
    }
});

menu.addEventListener('click', () => {
    menu.classList.toggle('is-active');
    menuLinks.classList.toggle('active');
});