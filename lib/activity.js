import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const active = new Set(['submitted', 'running', 'waiting', 'unknown']);
const LIMIT = 60;
export const voiceContext = new AsyncLocalStorage();
export const VOICE_CHAT_TOOL = 'dsh_voice_chat';
/** Keep the text suitable for speech even if the model ignores the length instruction. */
export function shortVoiceReply(value) {
    if (typeof value !== 'string')
        return '';
    const cleaned = value
        .replace(/```[^]*?```/g, ' ')
        .replace(/\[([^\]]+)\]\(https?:\/\/[^)]*\)/g, '$1')
        .replace(/https?:\/\/[^\s，。！？]+/g, '')
        .replace(/^\s*(?:#{1,6}|[-*>])\s+/gm, '')
        .replace(/[*_`]/g, '')
        .replace(/\s+/g, ' ').trim();
    const text = cleaned.split(/(?<=[。！？!?；;])\s*|(?<=\.)\s+/u).slice(0, 2).join(' ').trim();
    const chars = Array.from(text);
    return chars.length <= 90 ? text : chars.slice(0, 89).join('').trimEnd() + '…';
}
export function recordVoiceSubmission(sessionId, id) {
    const current = voiceContext.getStore();
    if (!current)
        return;
    current.activity.submit(sessionId, id, current);
    return () => current.activity.reject(id);
}
export class VoiceActivity {
    home;
    discover;
    log;
    tasks = [];
    remote = [];
    aliases = Object.create(null);
    chatSessions = Object.create(null);
    chatOutput = new Map();
    turns = new Map();
    query;
    discovery = 'unknown';
    file;
    constructor(home, discover, log) {
        this.home = home;
        this.discover = discover;
        this.log = log;
        this.file = join(home, 'voice-activity.json');
        try {
            const stored = JSON.parse(readFileSync(this.file, 'utf8'));
            this.tasks = Array.isArray(stored.tasks) ? stored.tasks.slice(0, LIMIT).map((task) => ({
                ...task, status: active.has(task.status) ? 'unknown' : task.status,
            })) : [];
            this.remote = Array.isArray(stored.remote) ? stored.remote.slice(0, LIMIT) : [];
            this.aliases = Object.assign(Object.create(null), stored.aliases);
            this.chatSessions = Object.assign(Object.create(null), stored.chatSessions);
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                this.log('无法读取语音活动记录');
        }
    }
    async computers(refresh = true, name = '') {
        if (refresh)
            await this.refresh();
        const local = { id: 'local', name: hostname(), status: 'online' };
        const rows = [local, ...this.remote.map(host => ({
                ...host, status: this.discovery === 'ok' ? this.online.has(host.id) ? 'online' : 'offline' : 'unknown',
            }))].map(row => ({ ...row, alias: this.aliases[row.id] ?? '', kind: row.id === 'local' ? 'local' : 'remote' }));
        const needle = normalize(name);
        const matches = needle ? rows.filter(row => [row.id, row.alias, row.name, row.kind === 'local' ? '本机' : ''].some(value => normalize(value) === needle)) : rows;
        return { computers: matches, discovery: this.discovery, ambiguous: !!needle && matches.length > 1 };
    }
    async setAlias(id, name) {
        const { computers } = await this.computers(false);
        if (!computers.some(row => row.id === id))
            throw new Error('找不到这台电脑，请刷新列表');
        const alias = name.trim();
        if (alias.length > 40 || /[\u0000-\u001f\u007f]/u.test(alias))
            throw new Error('别名须为 40 字符以内的可见文字');
        const key = normalize(alias);
        if (key && (key === '本机' && id !== 'local' || computers.some(row => row.id !== id
            && [row.alias, row.name, row.id].some(value => normalize(value) === key)))) {
            throw new Error('该名称已被另一台电脑使用');
        }
        const before = this.aliases[id];
        if (alias)
            this.aliases[id] = alias;
        else
            delete this.aliases[id];
        try {
            this.save();
        }
        catch (error) {
            if (before === undefined)
                delete this.aliases[id];
            else
                this.aliases[id] = before;
            throw error;
        }
        return this.computers(false);
    }
    recent(limit = 20, sourceId) {
        return this.tasks.filter(task => sourceId === undefined || task.sourceId === sourceId)
            .slice(0, Math.max(1, Math.min(LIMIT, limit))).map(({ turn, waits, sourceId: _sourceId, reply, ...task }) => ({
            ...task, computer: this.aliases.local || hostname(),
        }));
    }
    voiceSession(sourceId) {
        return this.chatSessions[sourceId];
    }
    bindVoiceSession(sourceId, sessionId) {
        const previous = this.chatSessions[sourceId];
        this.chatSessions[sourceId] = sessionId;
        try {
            this.save();
        }
        catch (error) {
            if (previous === undefined)
                delete this.chatSessions[sourceId];
            else
                this.chatSessions[sourceId] = previous;
            throw error;
        }
    }
    lastVoiceReply(sourceId) {
        const task = this.tasks.find(row => row.sourceId === sourceId && row.tool === VOICE_CHAT_TOOL
            && row.sessionId === this.voiceSession(sourceId));
        return task ? { status: task.status, reply: task.reply ?? '' } : undefined;
    }
    submit(sessionId, id, current) {
        const now = Date.now();
        const task = { id, sessionId, computerId: 'local', source: current.source, sourceId: current.sourceId,
            label: current.label, tool: current.tool, status: 'submitted', createdAt: now, updatedAt: now };
        this.tasks = [task, ...this.tasks].slice(0, LIMIT);
        this.persist();
    }
    reject(id) {
        const task = this.tasks.find(row => row.id === id);
        if (task)
            this.update(task, 'failed');
    }
    observe(sessionId, event) {
        const data = event.data ?? {};
        if (event.type === 'turn/start' && data.turn !== undefined) {
            this.turns.set(sessionId, data.turn);
            return;
        }
        if (event.type === 'user/message') {
            const task = this.tasks.find(row => row.sessionId === sessionId && row.id === data.id);
            if (task && active.has(task.status)) {
                task.turn = this.turns.get(sessionId);
                this.update(task, task.turn === undefined ? 'unknown' : 'running');
            }
            return;
        }
        const turn = data.turn ?? this.turns.get(sessionId);
        if (turn === undefined)
            return;
        if (event.type === 'turn/end')
            this.turns.delete(sessionId);
        for (const task of this.tasks.filter(row => row.sessionId === sessionId && row.turn === turn && active.has(row.status))) {
            if (event.type === 'turn/end') {
                task.waits = undefined;
                const reason = data.reason?.kind;
                if (reason === 'completed' && task.tool === VOICE_CHAT_TOOL) {
                    task.reply = shortVoiceReply(this.chatOutput.get(task.id));
                }
                this.chatOutput.delete(task.id);
                this.update(task, reason === 'completed' ? 'completed'
                    : reason === 'aborted' || reason === 'interrupted' || reason === 'cancelled' ? 'interrupted' : 'failed');
                continue;
            }
            if (task.tool === VOICE_CHAT_TOOL) {
                if (event.type === 'assistant/chunk' && data.chunk?.type === 'text-delta' && typeof data.chunk.text === 'string') {
                    this.chatOutput.set(task.id, (this.chatOutput.get(task.id) ?? '').concat(data.chunk.text).slice(0, 4000));
                }
                else if (event.type === 'assistant/message' && Array.isArray(data.message?.content)) {
                    const text = data.message.content.filter(block => block.type === 'text').map(block => block.text).join(' ');
                    if (text)
                        this.chatOutput.set(task.id, text.slice(0, 4000));
                }
            }
            const waitId = event.type === 'approval/asked' ? 'approval:' + data.id
                : event.type === 'tool/call' && ['ask_user_question', 'ask_user'].includes(data.name ?? '') && data.callId ? 'tool:' + data.callId : undefined;
            const answered = event.type === 'approval/decided' ? 'approval:' + data.id
                : event.type === 'tool/result' ? 'tool:' + data.message?.toolCallId : undefined;
            if (waitId && !task.waits?.includes(waitId)) {
                task.waits = [...(task.waits ?? []), waitId];
                this.update(task, 'waiting');
            }
            else if (answered && task.waits?.includes(answered)) {
                task.waits = task.waits.filter(id => id !== answered);
                this.update(task, task.waits.length ? 'waiting' : 'running');
            }
        }
    }
    online = new Set();
    async refresh() {
        this.query ??= (async () => {
            try {
                const result = await this.discover(AbortSignal.timeout(4000));
                if (!Array.isArray(result?.hosts))
                    throw new Error('Remote 工具未返回设备列表');
                const found = result.hosts.flatMap(item => {
                    if (typeof item?.hostId !== 'string' || typeof item.name !== 'string' || !item.hostId || item.hostId === 'local')
                        return [];
                    return [{ id: item.hostId, name: item.name, platform: typeof item.platform === 'string' ? item.platform : undefined }];
                });
                this.online = new Set(found.map(item => item.id));
                const catalog = new Map(this.remote.map(host => [host.id, host]));
                for (const item of found)
                    catalog.set(item.id, item);
                const remote = [...catalog.values()].sort((a, b) => +this.online.has(b.id) - +this.online.has(a.id)).slice(0, LIMIT);
                const changed = JSON.stringify(this.remote) !== JSON.stringify(remote);
                this.remote = remote;
                this.discovery = 'ok';
                if (changed)
                    this.persist();
            }
            catch {
                this.discovery = 'unavailable';
            }
        })().finally(() => { this.query = undefined; });
        await this.query;
    }
    update(task, status) {
        task.status = status;
        task.updatedAt = Date.now();
        this.persist();
    }
    persist() {
        try {
            this.save();
        }
        catch {
            this.log('无法保存语音活动记录');
        }
    }
    save() {
        mkdirSync(this.home, { recursive: true });
        const temporary = this.file + '.' + randomUUID() + '.tmp';
        try {
            writeFileSync(temporary, JSON.stringify({ tasks: this.tasks, remote: this.remote,
                aliases: this.aliases, chatSessions: this.chatSessions }), { mode: 0o600 });
            renameSync(temporary, this.file);
        }
        finally {
            rmSync(temporary, { force: true });
        }
    }
}
function normalize(value) {
    return value.trim().normalize('NFKC').toLocaleLowerCase();
}
//# sourceMappingURL=activity.js.map