import { useCallback, useEffect, useRef, useState } from 'react';
import { api, streamSse } from '../api/client';
import type { ChatMessage, ConversationSummary } from './types';

let localId = 1;

/** Agent 助手状态机：SSE 事件流 → 消息列表；会话切换与新建。 */
export function useAgentChat(siteId: number | null, sceneContext?: string) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const stoppedRef = useRef(false);

  // 组件卸载（如大屏页关闭问数抽屉）时中止在途 SSE，避免连接在后台读完
  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const refreshConversations = useCallback(async () => {
    if (!siteId) return;
    try {
      const list = await api<ConversationSummary[]>(`/api/assistant/conversations?site_id=${siteId}`);
      setConversations(list);
    } catch { /* 会话列表失败不打断对话 */ }
  }, [siteId]);

  useEffect(() => { void refreshConversations(); }, [refreshConversations]);

  // 切换站点时清空上下文，避免跨水库串话
  useEffect(() => {
    abortRef.current?.abort();
    setMessages([]);
    setConversationId(null);
    setConversations([]);
  }, [siteId]);

  const send = useCallback(async (question: string) => {
    const text = question.trim();
    if (!text || loading || !siteId) return;
    const userId = localId++;
    const assistantId = localId++;
    setMessages((prev) => [
      ...prev,
      { id: userId, role: 'user', parts: [{ type: 'text', text }], status: 'done' },
      { id: assistantId, role: 'assistant', parts: [], status: 'pending' },
    ]);
    setLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;
    stoppedRef.current = false;

    const patchAssistant = (patch: (message: ChatMessage) => ChatMessage) => {
      setMessages((prev) => prev.map((item) => (item.id === assistantId ? patch(item) : item)));
    };

    try {
      await streamSse(
        '/api/assistant/chat',
        {
          site_id: siteId,
          question: text,
          conversation_id: conversationId,
          ...(sceneContext ? { context: sceneContext } : {}),
        },
        ({ event, data }) => {
          if (event === 'message_start') {
            const id = typeof data.conversation_id === 'number' ? data.conversation_id : null;
            const wasNew = conversationId === null;
            if (id !== null && wasNew) setConversationId(id);
          } else if (event === 'text_delta') {
            const delta = String(data.delta ?? '');
            patchAssistant((message) => {
              const parts = [...message.parts];
              const last = parts[parts.length - 1];
              if (last && last.type === 'text') parts[parts.length - 1] = { type: 'text', text: last.text + delta };
              else parts.push({ type: 'text', text: delta });
              return { ...message, parts };
            });
          } else if (event === 'tool_call') {
            patchAssistant((message) => ({
              ...message,
              parts: [...message.parts, {
                type: 'tool_call',
                name: String(data.name ?? ''),
                args: data.args,
                source: String(data.source ?? 'external'),
              }],
            }));
          } else if (event === 'tool_result') {
            patchAssistant((message) => ({
              ...message,
              parts: [...message.parts, {
                type: 'tool_result',
                name: String(data.name ?? ''),
                content: String(data.summary ?? ''),
                source: String(data.source ?? 'external'),
              }],
            }));
          } else if (event === 'message_end') {
            patchAssistant((message) => ({
              ...message,
              status: 'done',
              model: typeof data.model === 'string' ? data.model : undefined,
              error: typeof data.error === 'string' && data.error ? data.error : undefined,
            }));
            void refreshConversations();
          } else if (event === 'error') {
            patchAssistant((message) => ({
              ...message,
              status: 'error',
              error: String(data.message ?? '服务异常'),
            }));
          }
        },
        controller.signal,
      );
    } catch (error) {
      // 用户主动停止或卸载触发的 abort 不是故障，保留已收到的部分回答
      if (stoppedRef.current || (error instanceof DOMException && error.name === 'AbortError')) {
        patchAssistant((message) => ({ ...message, status: 'done' }));
      } else {
        const detail = error instanceof Error ? error.message : '请求失败';
        patchAssistant((message) => ({ ...message, status: 'error', error: detail }));
      }
    } finally {
      setLoading(false);
      abortRef.current = null;
      stoppedRef.current = false;
    }
  }, [conversationId, loading, refreshConversations, sceneContext, siteId]);

  const stop = useCallback(() => {
    stoppedRef.current = true;
    abortRef.current?.abort();
    setLoading(false);
    setMessages((prev) => prev.map((item) => (item.status === 'pending' ? { ...item, status: 'done' } : item)));
  }, []);

  const newConversation = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
    setConversationId(null);
  }, []);

  const openConversation = useCallback(async (id: number) => {
    abortRef.current?.abort();
    try {
      const history = await api<Array<{
        id: number; role: 'user' | 'assistant'; content: Array<{ type: string; text?: string; name?: string; args?: unknown; content?: string; source?: string }>;
        model_name?: string; error?: string;
      }>>(`/api/assistant/conversations/${id}/messages`);
      setConversationId(id);
      setMessages(history.map((row) => ({
        id: row.id,
        role: row.role,
        parts: row.content.map((part) => {
          if (part.type === 'text') return { type: 'text' as const, text: String(part.text ?? '') };
          if (part.type === 'tool_call') return { type: 'tool_call' as const, name: String(part.name ?? ''), args: part.args, source: String(part.source ?? 'external') };
          return { type: 'tool_result' as const, name: String(part.name ?? ''), content: String(part.content ?? ''), source: String(part.source ?? 'external') };
        }),
        status: 'done' as const,
        model: row.model_name || undefined,
        error: row.error || undefined,
      })));
    } catch { /* 打开会话失败保持现状 */ }
  }, []);

  const deleteConversation = useCallback(async (id: number) => {
    try {
      await api(`/api/assistant/conversations/${id}`, { method: 'DELETE' });
    } catch { /* 删除失败仍按本地处理刷新列表 */ }
    if (id === conversationId) {
      setMessages([]);
      setConversationId(null);
    }
    void refreshConversations();
  }, [conversationId, refreshConversations]);

  return { messages, conversationId, loading, conversations, send, stop, newConversation, openConversation, deleteConversation };
}
