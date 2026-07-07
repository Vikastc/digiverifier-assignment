import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';

type Status = 'active' | 'validated' | 'submitted';

type TreeNode =
  | { type: 'segment'; key: string }
  | { type: 'attribute'; attribute: string; operator: string; value: unknown }
  | { type: 'AND' | 'OR'; children: TreeNode[] };

type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
};

type Conversation = {
  id: string;
  messages: Array<{ role: string; content?: unknown }>;
  tree_draft: TreeNode | null;
  status: Status;
};

type BootstrapStatus = {
  ready: boolean;
  attrCount: number;
  segCount: number;
};

type TurnResult = {
  reply: string;
  tree_draft: TreeNode | null;
  status: Status;
};

type SubmitResult = {
  ok: boolean;
  final_tree?: TreeNode;
  validation?: unknown;
  error?: string;
};

const CONVERSATION_KEY = 'dt-agent-conversation-id';

export default function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapStatus | null>(null);
  const [conversationId, setConversationId] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [treeDraft, setTreeDraft] = useState<TreeNode | null>(null);
  const [status, setStatus] = useState<Status>('active');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [submitResult, setSubmitResult] = useState<SubmitResult | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const statusLabel = useMemo(() => {
    if (!bootstrap) return 'Checking cache';
    if (!bootstrap.ready) return 'Cache unavailable';
    if (status === 'submitted') return 'Submitted';
    if (status === 'validated') return 'Validated';
    return 'Drafting';
  }, [bootstrap, status]);

  useEffect(() => {
    void boot();
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, busy]);

  async function boot() {
    try {
      const cache = await api<BootstrapStatus>('/api/bootstrap/status');
      setBootstrap(cache);

      const savedId = localStorage.getItem(CONVERSATION_KEY);
      if (savedId) {
        try {
          const existing = await api<Conversation>(`/api/conversations/${savedId}`);
          applyConversation(existing);
          return;
        } catch {
          localStorage.removeItem(CONVERSATION_KEY);
        }
      }

      await startConversation();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function startConversation() {
    setBusy(true);
    setError('');
    setSubmitResult(null);
    try {
      const created = await api<{ id: string }>('/api/conversations', { method: 'POST' });
      localStorage.setItem(CONVERSATION_KEY, created.id);
      setConversationId(created.id);
      setMessages([]);
      setTreeDraft(null);
      setStatus('active');
      setInput('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function sendMessage(event: FormEvent) {
    event.preventDefault();
    const userMessage = input.trim();
    if (!userMessage || !conversationId || busy) return;

    setInput('');
    setError('');
    setSubmitResult(null);
    setMessages(prev => [...prev, { role: 'user', content: userMessage }]);
    setBusy(true);

    try {
      const result = await api<TurnResult>(`/api/conversations/${conversationId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userMessage }),
      });
      setMessages(prev => [...prev, { role: 'assistant', content: result.reply }]);
      setTreeDraft(result.tree_draft);
      setStatus(result.status);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function submitTree() {
    if (!conversationId || status !== 'validated' || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await api<SubmitResult>(`/api/conversations/${conversationId}/submit`, { method: 'POST' });
      setSubmitResult(result);
      if (result.ok) setStatus('submitted');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function applyConversation(conversation: Conversation) {
    setConversationId(conversation.id);
    setMessages(toChatMessages(conversation.messages));
    setTreeDraft(conversation.tree_draft);
    setStatus(conversation.status);
  }

  return (
    <div className="app">
      <header className="app-header">
        <div className="header-brand">
          <p className="eyebrow">Decision Tree Agent</p>
          <h1>Targeting Logic Builder</h1>
        </div>
        <div className="header-meta">
          <StatusPill label={statusLabel} tone={status === 'submitted' ? 'done' : status === 'validated' ? 'good' : 'neutral'} />
          <div className="cache-metrics">
            <span>{bootstrap?.attrCount ?? '--'} attrs</span>
            <span>{bootstrap?.segCount ?? '--'} segments</span>
          </div>
        </div>
      </header>

      <main className="split-layout">
        <section className="chat-panel" aria-label="Chat">
          <div className="chat-panel-header">
            <div className="chat-panel-header-top">
              <div>
                <p className="panel-eyebrow">Copilot Chat</p>
                <h2>Build the audience rule</h2>
              </div>
              <button className="btn btn-secondary btn-sm" type="button" onClick={startConversation} disabled={busy}>
                New
              </button>
            </div>
            <div className="phase-indicator" aria-label="Progress">
              <PhaseStep label="Draft" done={Boolean(treeDraft)} active={!treeDraft} />
              <div className="phase-connector" />
              <PhaseStep label="Validate" done={status === 'validated' || status === 'submitted'} active={Boolean(treeDraft) && status === 'active'} />
              <div className="phase-connector" />
              <PhaseStep label="Submit" done={status === 'submitted'} active={status === 'validated'} />
            </div>
          </div>

          <div className="chat-scroll-shell" ref={scrollRef} role="log">
            <div className="chat-messages">
              {messages.length === 0 && (
                <div className="empty-state">
                  <p>Start with a segment, attribute rule, or boolean combination.</p>
                </div>
              )}
              {messages.map((message, index) => (
                <div className={`chat-bubble chat-bubble--${message.role}`} key={`${message.role}-${index}`}>
                  <span className="chat-bubble-label">{message.role === 'user' ? 'You' : 'Agent'}</span>
                  <p className="chat-bubble-content">{message.content}</p>
                </div>
              ))}
              {status === 'validated' && !busy && (
                <div className="validated-cta" role="status">
                  <span className="validated-cta-icon">✅</span>
                  <span>Tree validated — click <strong>Validate &amp; Submit</strong> on the right to finalize.</span>
                </div>
              )}
              {status === 'submitted' && (
                <div className="validated-cta validated-cta--submitted" role="status">
                  <span className="validated-cta-icon">🎉</span>
                  <span>Submitted! <code>final_tree.json</code> and <code>validation_report.json</code> written.</span>
                </div>
              )}
              {busy && (
                <div className="chat-typing-row" role="status" aria-live="polite" aria-label="Assistant is working">
                  <div className="chat-typing-bubble">
                    <span className="chat-typing-dot" />
                    <span className="chat-typing-dot" />
                    <span className="chat-typing-dot" />
                  </div>
                </div>
              )}
            </div>
          </div>

          <form className="chat-input-area" onSubmit={sendMessage}>
            {error && <div className="error-banner">{error}</div>}
            <div className="chat-input-row">
              <input
                className="input chat-input"
                value={input}
                onChange={event => setInput(event.target.value)}
                placeholder="Create a final tree for users in the email_verified segment"
                disabled={busy || !bootstrap?.ready}
              />
              <button className="btn btn-primary" type="submit" disabled={busy || !input.trim() || !bootstrap?.ready}>
                Send
              </button>
            </div>
          </form>
        </section>

        <section className="work-panel" aria-label="Decision tree preview">
          <div className="work-shell">
            <section className="summary-band">
              <div>
                <p className="panel-eyebrow">Current Tree</p>
                <h2>{treeDraft ? 'Validated draft preview' : 'No draft yet'}</h2>
              </div>
              <button className="btn btn-primary" type="button" onClick={submitTree} disabled={busy || status !== 'validated'}>
                Validate & Submit
              </button>
            </section>

            <section className="tree-surface">
              {treeDraft ? <TreeView node={treeDraft} /> : <div className="empty-tree">Waiting for a proposed tree.</div>}
            </section>

            <section className="json-panel">
              <div className="json-panel-header">
                <p className="panel-eyebrow">JSON</p>
                <StatusPill label={status} tone={status === 'submitted' ? 'done' : status === 'validated' ? 'good' : 'neutral'} />
              </div>
              <pre>{JSON.stringify(treeDraft ?? { tree: null }, null, 2)}</pre>
            </section>

            {submitResult && (
              <section className="submit-panel">
                <p className="panel-eyebrow">Submit Result</p>
                <pre>{JSON.stringify(submitResult, null, 2)}</pre>
              </section>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

function TreeView({ node }: { node: TreeNode }) {
  if (node.type === 'AND' || node.type === 'OR') {
    return (
      <div className="tree-node tree-node--logic">
        <div className="tree-node-title">{node.type}</div>
        <div className="tree-children">
          {node.children.map((child, index) => (
            <TreeView node={child} key={index} />
          ))}
        </div>
      </div>
    );
  }

  if (node.type === 'segment') {
    return (
      <div className="tree-node">
        <div className="tree-node-title">Segment</div>
        <code>{node.key}</code>
      </div>
    );
  }

  if (node.type === 'attribute') {
    return (
      <div className="tree-node">
        <div className="tree-node-title">Attribute</div>
        <code>
          {node.attribute} {node.operator} {JSON.stringify(node.value)}
        </code>
      </div>
    );
  }

  return null;
}

function PhaseStep({ label, active, done }: { label: string; active: boolean; done: boolean }) {
  return (
    <div className={`phase-step ${active ? 'phase-step--active' : ''} ${done ? 'phase-step--done' : ''}`}>
      <span className="phase-step-num">{done ? '✓' : ''}</span>
      <span className="phase-step-label">{label}</span>
    </div>
  );
}

function StatusPill({ label, tone }: { label: string; tone: 'neutral' | 'good' | 'done' }) {
  return <span className={`status-pill status-pill--${tone}`}>{label}</span>;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof json.error === 'string' ? json.error : `Request failed: ${response.status}`);
  }
  return json as T;
}

function toChatMessages(messages: Conversation['messages']): ChatMessage[] {
  return messages.flatMap(message => {
    if ((message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string') {
      return [{ role: message.role, content: message.content }];
    }
    return [];
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected error';
}
