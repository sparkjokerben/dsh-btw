import { describe, expect, it } from 'vitest'
import { MAX_SIDE_HISTORY_EXCHANGES } from '../src/limits'
import { SideJobs } from '../src/server/jobs'
import { SideHistory } from '../src/server/side-history'
import { parseCloseRequest } from '../src/shared'

describe('旁问历史', () => {
  it('关闭请求兼容纯 id，并能携带 forget', () => {
    expect(parseCloseRequest('request01')).toEqual({ id: 'request01', forget: false })
    expect(parseCloseRequest('{"id":"request01","forget":true}')).toEqual({ id: 'request01', forget: true })
    expect(() => parseCloseRequest('{"id":42}')).toThrow()
  })

  it('按主会话隔离并只保留最近 20 组', () => {
    const history = new SideHistory()
    for (let index = 0; index < 25; index++) {
      history.append('a', { id: `id${index}`, question: `q${index}`, answer: `a${index}` })
    }
    history.append('b', { id: 'bid', question: 'bq', answer: 'ba' })

    const a = history.list('a')
    expect(a).toHaveLength(MAX_SIDE_HISTORY_EXCHANGES)
    expect(a[0]).toEqual({ id: 'id5', question: 'q5', answer: 'a5' })
    expect(a.at(-1)).toEqual({ id: 'id24', question: 'q24', answer: 'a24' })
    expect(history.list('b')).toEqual([{ id: 'bid', question: 'bq', answer: 'ba' }])
  })

  it('失败回答不进入历史，已交给启动方的历史快照不会被后续追加改动', async () => {
    const histories: { question: string; answer: string }[][] = []
    let call = 0
    const jobs = new SideJobs(async request => {
      histories.push([...request.history])
      call++
      const output = [{ type: 'text', text: call === 1 ? '成功答案' : '失败答案' }]
      return {
        result: Promise.resolve({ stopReason: call === 1 ? 'completed' : 'error', output }),
        dispose: async () => {},
      }
    })

    await jobs.ask('parent', 'history-1', '问题1')
    await jobs.ask('parent', 'history-2', '问题2')
    await jobs.ask('parent', 'history-3', '问题3')

    expect(histories[0]).toEqual([])
    expect(histories[1]).toEqual([{ id: 'history-1', question: '问题1', answer: '成功答案' }])
    expect(histories[2]).toEqual([{ id: 'history-1', question: '问题1', answer: '成功答案' }])
  })

  it('删除中间一组后，下一次旁问只看到剩余历史', async () => {
    const histories: { id: string; question: string; answer: string }[][] = []
    const jobs = new SideJobs(async request => {
      histories.push([...request.history])
      return {
        result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: `答案 ${request.id}` }] }),
        dispose: async () => {},
      }
    })

    await jobs.ask('parent', 'remove-1', '问题1')
    await jobs.ask('parent', 'remove-2', '问题2')
    await jobs.ask('parent', 'remove-3', '问题3')
    await jobs.close('parent', 'remove-2', true)
    expect(jobs.historyOf('parent').map(item => item.id)).toEqual(['remove-1', 'remove-3'])
    await jobs.ask('parent', 'remove-4', '问题4')

    expect(histories[3]?.map(item => item.id)).toEqual(['remove-1', 'remove-3'])
  })
})
