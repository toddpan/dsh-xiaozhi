import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { recordVoiceSubmission, shortVoiceReply, VOICE_CHAT_TOOL, VoiceActivity, voiceContext } from '../lib/activity.js'
import { VoiceChat } from '../lib/voice-chat.js'

test('an alias follows its device ID through a rename, disconnect and restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xiaozhi-activity-'))
  let hosts = [{ hostId: 'remote-1', name: 'Old host' }, { hostId: 'remote-2', name: 'Another host' }]
  let unavailable = false
  const discover = async () => {
    if (unavailable) throw new Error('Remote unavailable')
    return { hosts }
  }
  try {
    let activity = new VoiceActivity(dir, discover, assert.fail)
    await activity.computers()
    await activity.setAlias('remote-1', '主机')
    await assert.rejects(activity.setAlias('remote-2', '主机'), /该名称已/)
    hosts = [{ hostId: 'remote-1', name: 'New host' }]
    const online = (await activity.computers(true, '主机')).computers[0]
    assert.equal(online.name, 'New host')
    assert.equal(online.status, 'online')
    activity = new VoiceActivity(dir, discover, assert.fail)
    hosts = []
    assert.equal((await activity.computers(true, '主机')).computers[0].status, 'offline')
    unavailable = true
    assert.equal((await activity.computers(true, '主机')).computers[0].status, 'unknown')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a queued voice task follows its own turn and remains private to its endpoint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xiaozhi-activity-'))
  try {
    const activity = new VoiceActivity(dir, async () => ({ hosts: [] }), assert.fail)
    const send = (id, sourceId) => voiceContext.run({ activity, tool: 'dsh_say', source: '小智', sourceId },
      () => recordVoiceSubmission('session-1', id))
    const emit = (type, data) => activity.observe('session-1', { type, data })
    const state = () => activity.recent(10, 'a')[0]?.status
    emit('turn/start', { turn: 1 })
    send('new-message', 'a')
    emit('user/message', { id: 'previous-message' })
    emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
    assert.equal(state(), 'submitted')
    emit('turn/start', { turn: 2 })
    emit('user/message', { id: 'new-message' })
    assert.equal(state(), 'running')
    emit('approval/asked', { id: 'approval-1' })
    assert.equal(state(), 'waiting')
    emit('approval/decided', { id: 'approval-1' })
    assert.equal(state(), 'running')
    emit('turn/end', { turn: 2, reason: { kind: 'completed' } })
    assert.equal(state(), 'completed')
    const reject = send('rejected-message', 'b')
    reject()
    assert.equal(activity.recent(10, 'b')[0].status, 'failed')
    assert.equal(activity.recent(10, 'a').length, 1)
    const reopened = new VoiceActivity(dir, async () => ({ hosts: [] }), assert.fail)
    assert.equal(reopened.recent(10, 'a')[0].status, 'completed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('voice chat reuses one isolated session per endpoint and stores only a short last reply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xiaozhi-chat-'))
  try {
    let activity = new VoiceActivity(dir, async () => ({ hosts: [] }), assert.fail)
    let created = 0
    const used = []
    const raw = '**第一句。** 第二句！第三句不播报。'
    const makeChat = () => new VoiceChat({
      activity,
      create: async () => 'session-' + ++created,
      send: async (sessionId, prompt) => {
        assert.match(prompt, /最多两句/)
        const id = 'message-' + used.push(sessionId)
        recordVoiceSubmission(sessionId, id)
        return { pending: true }
      },
    })
    let chat = makeChat()
    const say = sourceId => voiceContext.run({ activity, tool: VOICE_CHAT_TOOL, source: sourceId, sourceId },
      () => chat.say(sourceId, sourceId, '记住我喜欢听歌'))
    assert.match(await say('A'), /稍后/)
    assert.match(await say('A'), /处理/)
    const emit = (type, data) => activity.observe('session-1', { type, data })
    emit('turn/start', { turn: 3 })
    emit('user/message', { id: 'message-1' })
    emit('assistant/message', { message: { content: [{ type: 'text', text: raw }] } })
    emit('turn/end', { turn: 3, reason: { kind: 'completed' } })
    assert.equal(chat.last('A'), '第一句。 第二句！')
    assert.match(chat.last('B'), /没有回复/)
    activity = new VoiceActivity(dir, async () => ({ hosts: [] }), assert.fail)
    chat = makeChat()
    assert.equal(chat.last('A'), '第一句。 第二句！')
    await say('A')
    await say('B')
    assert.deepEqual(used, ['session-1', 'session-1', 'session-2'])
    assert.equal(Array.from(shortVoiceReply('🍟'.repeat(150))).length, 90)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
