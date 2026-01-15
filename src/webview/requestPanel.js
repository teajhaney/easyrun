const vscode = acquireVsCodeApi();
let currentRequestId = null;

function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

// Tab switching
document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
        const tabName = tab.dataset.tab;
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById(`${tabName}-tab`).classList.add('active');
    });
});

// Response tab switching
document.querySelectorAll('.response-tab').forEach(tab => {
    tab.addEventListener('click', () => {
        const tabName = tab.dataset.tab;
        document.querySelectorAll('.response-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.response-pane').forEach(p => p.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById(tabName).classList.add('active');
    });
});

// Auth type switching
document.getElementById('auth-type').addEventListener('change', (e) => {
    const type = e.target.value;
    document.getElementById('auth-bearer').style.display = 'none';
    document.getElementById('auth-basic').style.display = 'none';
    document.getElementById('auth-apikey').style.display = 'none';
    
    if (type !== 'none') {
        document.getElementById(`auth-${type}`).style.display = 'block';
    }
});

// Body type switching
document.querySelectorAll('input[name="bodyType"]').forEach(radio => {
    radio.addEventListener('change', (e) => {
        document.getElementById('body-json').style.display = 'none';
        document.getElementById('body-form').style.display = 'none';
        document.getElementById('body-file').style.display = 'none';
        
        if (e.target.value === 'json') {
            document.getElementById('body-json').style.display = 'block';
        } else if (e.target.value === 'form') {
            document.getElementById('body-form').style.display = 'block';
        } else if (e.target.value === 'file') {
            document.getElementById('body-file').style.display = 'block';
        }
    });
});

// Add row functions
function addParamRow() {
    const container = document.getElementById('params-container');
    const row = createKVRow();
    container.appendChild(row);
}

function addHeaderRow() {
    const container = document.getElementById('headers-container');
    const row = createKVRow();
    container.appendChild(row);
}

function addFileRow() {
    const container = document.getElementById('file-container');
    const row = document.createElement('div');
    row.className = 'file-row';
    row.innerHTML = `
        <input type="text" placeholder="Field name" class="file-field" />
        <button class="file-select-btn" onclick="selectFile(this)">Choose File</button>
        <span class="file-name">No file chosen</span>
        <button class="remove-btn">×</button>
    `;
    row.querySelector('.remove-btn').addEventListener('click', () => row.remove());
    container.appendChild(row);
}

function createKVRow() {
    const row = document.createElement('div');
    row.className = 'kv-row';
    row.innerHTML = `
        <input type="text" placeholder="Key" class="kv-key" />
        <input type="text" placeholder="Value" class="kv-value" />
        <button class="remove-btn">×</button>
    `;
    row.querySelector('.remove-btn').addEventListener('click', () => row.remove());
    return row;
}

function selectFile(btn) {
    vscode.postMessage({
        command: 'selectFile',
        rowIndex: Array.from(btn.parentElement.parentElement.children).indexOf(btn.parentElement)
    });
}

// Global state for response
let lastResponse = null;
let isPretty = true;

// Toggle Pretty/Raw
document.getElementById('pretty-raw-toggle').addEventListener('click', (e) => {
    isPretty = !isPretty;
    e.target.textContent = isPretty ? 'Raw' : 'Pretty';
    e.target.classList.toggle('active', !isPretty);
    updateResponseDisplay();
});

function updateResponseDisplay() {
    if (!lastResponse) return;
    
    const bodyPane = document.getElementById('response-body');
    if (isPretty) {
        bodyPane.innerHTML = syntaxHighlight(lastResponse.body);
    } else {
        bodyPane.textContent = JSON.stringify(lastResponse.body, null, 2);
    }
    
    document.getElementById('response-headers').textContent = JSON.stringify(lastResponse.headers, null, 2);
}

function syntaxHighlight(json) {
    if (typeof json !== 'string') {
        json = JSON.stringify(json, undefined, 2);
    }
    json = json.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return json.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g, function (match) {
        let cls = 'json-value number';
        if (/^"/.test(match)) {
            if (/:$/.test(match)) {
                cls = 'json-key';
                return '<span class="' + cls + '">' + match.slice(0, -1) + '</span>:';
            } else {
                cls = 'json-value string';
            }
        } else if (/true|false/.test(match)) {
            cls = 'json-value boolean';
        } else if (/null/.test(match)) {
            cls = 'json-value null';
        }
        return '<span class="' + cls + '">' + match + '</span>';
    });
}

// State Syncing
const syncTask = debounce(() => {
    if (!currentRequestId) return;
    const state = collectCurrentState();
    vscode.postMessage({
        command: 'updateRequest',
        requestId: currentRequestId,
        updates: {
            inputs: state.inputs,
            auth: state.auth
        }
    });
}, 500);

function collectCurrentState() {
    // Collect params
    const params = {};
    document.querySelectorAll('#params-container .kv-row').forEach(row => {
        const key = row.querySelector('.kv-key').value;
        const value = row.querySelector('.kv-value').value;
        if (key) params[key] = value;
    });
    
    // Collect headers
    const headers = {};
    document.querySelectorAll('#headers-container .kv-row').forEach(row => {
        const key = row.querySelector('.kv-key').value;
        const value = row.querySelector('.kv-value').value;
        if (key) headers[key] = value;
    });

    // Collect Auth
    const authType = document.getElementById('auth-type').value;
    const authData = { type: authType };
    if (authType === 'bearer') {
        authData.token = document.getElementById('token').value;
    } else if (authType === 'basic') {
        authData.username = document.getElementById('username').value;
        authData.password = document.getElementById('password').value;
    } else if (authType === 'apikey') {
        authData.key = document.getElementById('apikey-key').value;
        authData.value = document.getElementById('apikey-value').value;
        authData.in = document.getElementById('apikey-in').value;
    }
    
    // Collect body
    let body = {};
    let contentType = 'application/json';
    const bodyType = document.querySelector('input[name="bodyType"]:checked').value;
    
    if (bodyType === 'json') {
        try {
            body = JSON.parse(document.getElementById('body-json').value || '{}');
        } catch (e) {
            body = document.getElementById('body-json').value; // Keep raw if invalid
        }
    } else if (bodyType === 'form') {
        document.querySelectorAll('#body-form .kv-row').forEach(row => {
            const key = row.querySelector('.kv-key').value;
            const value = row.querySelector('.kv-value').value;
            if (key) body[key] = value;
        });
    }

    return {
        inputs: { params, query: {}, body, headers, contentType },
        auth: authData
    };
}

// Add listeners to all inputs for syncing
document.addEventListener('input', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') {
        syncTask();
    }
});

function renderCollection(collection) {
    const list = document.getElementById('collection-list');
    list.innerHTML = '';
    
    collection.forEach(item => {
        const div = document.createElement('div');
        div.className = `collection-item ${item.active ? 'active' : ''}`;
        div.innerHTML = `
            <span class="method-badge method-${item.method.toLowerCase()}">${item.method}</span>
            <span class="route-path">${item.path}</span>
            <span class="delete-btn" title="Remove">&times;</span>
        `;
        
        div.addEventListener('click', (e) => {
            if (e.target.classList.contains('delete-btn')) {
                vscode.postMessage({ command: 'deleteRequest', requestId: item.id });
            } else {
                vscode.postMessage({ command: 'switchRequest', requestId: item.id });
            }
        });
        
        list.appendChild(div);
    });
}

function updateFromState(state) {
    currentRequestId = state.id;
    document.getElementById('method').value = state.route.method;
    document.getElementById('url').value = state.url;
    
    // Hide loader immediately whenever we switch state
    resetSendButton();

    // Render Params
    const paramsContainer = document.getElementById('params-container');
    paramsContainer.innerHTML = '';
    Object.entries(state.inputs.params || {}).forEach(([key, value]) => {
        const row = createKVRow();
        row.querySelector('.kv-key').value = key;
        row.querySelector('.kv-value').value = value;
        paramsContainer.appendChild(row);
    });

    // Render Headers
    const headersContainer = document.getElementById('headers-container');
    headersContainer.innerHTML = '';
    Object.entries(state.inputs.headers || {}).forEach(([key, value]) => {
        const row = createKVRow();
        row.querySelector('.kv-key').value = key;
        row.querySelector('.kv-value').value = value;
        headersContainer.appendChild(row);
    });

    // Render Auth
    if (state.auth) {
        document.getElementById('auth-type').value = state.auth.type;
        document.getElementById('auth-type').dispatchEvent(new Event('change'));
        if (state.auth.type === 'bearer') {
            document.getElementById('token').value = state.auth.token || '';
        } else if (state.auth.type === 'basic') {
            document.getElementById('username').value = state.auth.username || '';
            document.getElementById('password').value = state.auth.password || '';
        } else if (state.auth.type === 'apikey') {
            document.getElementById('apikey-key').value = state.auth.key || '';
            document.getElementById('apikey-value').value = state.auth.value || '';
            document.getElementById('apikey-in').value = state.auth.in || 'header';
        }
    } else {
        // Reset to No Auth if no auth state provided
        document.getElementById('auth-type').value = 'none';
        document.getElementById('auth-type').dispatchEvent(new Event('change'));
        document.getElementById('token').value = '';
        document.getElementById('username').value = '';
        document.getElementById('password').value = '';
        document.getElementById('apikey-key').value = '';
        document.getElementById('apikey-value').value = '';
    }

    // Render Body
    const bodyTextArea = document.getElementById('body-json');
    if (state.inputs.body) {
        if (typeof state.inputs.body === 'object') {
            bodyTextArea.value = JSON.stringify(state.inputs.body, null, 2);
        } else {
            bodyTextArea.value = state.inputs.body;
        }
    } else {
        bodyTextArea.value = '';
    }

    // Render Response if exists
    if (state.response) {
        lastResponse = state.response;
        const statusBadge = document.getElementById('response-status');
        statusBadge.textContent = `${state.response.status} ${state.response.statusText}`;
        statusBadge.className = 'status-badge ' + (state.response.status < 400 ? 'success' : 'error');
        document.getElementById('response-time').textContent = `${state.response.time}ms`;
        updateResponseDisplay();
    } else {
        lastResponse = null;
        document.getElementById('response-status').textContent = '';
        document.getElementById('response-time').textContent = '';
        document.getElementById('response-body').textContent = '';
        document.getElementById('response-headers').textContent = '';
    }
}

function resetSendButton() {
    const sendBtn = document.getElementById('send-btn');
    const loader = document.getElementById('loader');
    loader.style.display = 'none';
    sendBtn.textContent = 'Send';
    sendBtn.classList.remove('active-request');
}

// Handle messages from extension
// Send request
document.getElementById('send-btn').addEventListener('click', () => {
    const sendBtn = document.getElementById('send-btn');
    const method = document.getElementById('method').value;
    const url = document.getElementById('url').value;
    const loader = document.getElementById('loader');

    // Handle Cancellation
    if (sendBtn.classList.contains('active-request')) {
        vscode.postMessage({ command: 'cancelRequest' });
        resetSendButton();
        return;
    }

    const state = collectCurrentState();
    let files = [];
    const bodyType = document.querySelector('input[name="bodyType"]:checked').value;

    if (bodyType === 'file') {
        document.querySelectorAll('#file-container .file-row').forEach(row => {
            const fieldName = row.querySelector('.file-field').value;
            const fileNameSpan = row.querySelector('.file-name');
            const filePath = fileNameSpan.dataset.filePath;
            if (fieldName && filePath) files.push({ fieldName, filePath });
        });
    }

    // Activate loading state
    loader.style.display = 'flex';
    sendBtn.textContent = 'Cancel';
    sendBtn.classList.add('active-request');

    vscode.postMessage({
        command: 'sendRequest',
        data: {
            method,
            url,
            ...state.inputs,
            auth: state.auth,
            files
        }
    });
});

window.addEventListener('message', event => {
    const message = event.data;
    
    switch (message.command) {
        case 'updateState':
            updateFromState(message.state);
            renderCollection(message.collection);
            break;
            
        case 'fileSelected':
            const fileRows = document.querySelectorAll('#file-container .file-row');
            if (fileRows[message.rowIndex]) {
                const fileNameSpan = fileRows[message.rowIndex].querySelector('.file-name');
                fileNameSpan.textContent = message.fileName;
                fileNameSpan.dataset.filePath = message.filePath;
                syncTask();
            }
            break;
            
        case 'showResponse':
            lastResponse = message;
            const statusBadge = document.getElementById('response-status');
            statusBadge.textContent = `${message.status} ${message.statusText}`;
            statusBadge.className = 'status-badge ' + (message.status < 400 ? 'success' : 'error');
            
            document.getElementById('response-time').textContent = `${message.time}ms`;
            updateResponseDisplay();

            resetSendButton();
            break;

    }
});

