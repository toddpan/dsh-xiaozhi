import { shortVoiceReply } from './activity.js';
const instructions = [
    '这是小智的长期语音对话。根据本会话上下文回答用户这一轮的问题。',
    '请直接用用户的语言口语作答，最多两句，中文尽量不超过 60 字。先给结论。',
    '不要用标题、列表、Markdown、代码块或网址。即使用户要求展开，也先给适合语音播报的简短摘要。',
].join('\n');
export class VoiceChat {
    deps;
    sending;
    constructor(deps, sending = new Set()) {
        this.deps = deps;
        this.sending = sending;
    }
    last(sourceId) {
        const latest = this.deps.activity.lastVoiceReply(sourceId);
        switch (latest?.status) {
            case 'completed': return shortVoiceReply(latest.reply) || '上一句处理完了，但没有文字回复。';
            case 'submitted':
            case 'running': return '上一句还在处理，稍后可以再问。';
            case 'waiting': return '上一句在等确认，请查看桌面会话。';
            case 'failed': return '上一句处理失败，请查看桌面会话。';
            case 'interrupted': return '上一句已中断，可以重新问。';
            case 'unknown': return '上一句的状态暂时查不到，请查看桌面会话。';
            default: return '这个语音会话还没有回复。';
        }
    }
    async say(sourceId, source, value) {
        const prompt = typeof value === 'string' ? value.trim() : '';
        if (!prompt)
            throw new Error('请提供要说的话。');
        if (prompt.length > 4000)
            throw new Error('这段话太长，请分几句说。');
        if (this.sending.has(sourceId))
            return '上一句还在发送，请稍等。';
        const previous = this.deps.activity.lastVoiceReply(sourceId)?.status;
        if (previous === 'submitted' || previous === 'running' || previous === 'waiting')
            return this.last(sourceId);
        this.sending.add(sourceId);
        try {
            let sessionId = this.deps.activity.voiceSession(sourceId);
            if (!sessionId) {
                sessionId = await this.deps.create('小智对话 · ' + source.slice(0, 40));
                this.deps.activity.bindVoiceSession(sourceId, sessionId);
            }
            const result = await this.deps.send(sessionId, instructions + '\n\n用户这句：' + prompt);
            if (result.pending)
                return '我收到啦，稍后可以问我上一句的回复。';
            return shortVoiceReply(result.choices?.[0]?.message?.content) || this.last(sourceId);
        }
        finally {
            this.sending.delete(sourceId);
        }
    }
}
//# sourceMappingURL=voice-chat.js.map