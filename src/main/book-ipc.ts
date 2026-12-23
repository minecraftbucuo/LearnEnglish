import { app, dialog, ipcMain, session } from 'electron'
import { writeFile } from 'node:fs/promises'
import { CH } from '@shared/channels'
import type { Rating } from '@shared/types'
import { Books } from './books'
import { exportCsv, previewImport } from './book-data'
import { answerBook, bookHistory, bookProgress, collectionCounts, personalDefinitions } from './db'
import { getSettings, setSettings } from './settings'
import { broadcast } from './windows'

export let books: Books

function preview(text: string) {
  const active = getSettings().activeBook
  const saved = personalDefinitions()
  return previewImport(text, (word) => saved(word) ?? books.lookup(word, active)
    .find((w) => w.word.toLowerCase() === word.toLowerCase()))
}

export function registerBooks(dataDir: string): void {
  books = new Books(dataDir, (value) => broadcast(CH.BOOK_TRANSFER, value))
  app.once('will-quit', () => books.cancel())
  ipcMain.handle(CH.BOOK_LIST, () => {
    const history = bookHistory()
    return { collections: collectionCounts(), transfer: books.transfer, books: books.list().map((info) => {
      const book = books.get(info.id)
      return book ? { ...info, progress: bookProgress(book, history) } : info
    }) }
  })
  ipcMain.handle(CH.BOOK_WORDS, (_e, id: string) => books.get(id)?.words ?? [])
  ipcMain.handle(CH.BOOK_ARTICLE, (_e, word: string) => books.article(word))
  ipcMain.handle(CH.BOOK_INSTALL, async (_e, id: string) => {
    // 不复用默认会话的 Cookie 和磁盘网络缓存。
    const ok = await books.install(id, (url, init) => session.fromPartition('book-download', { cache: false }).fetch(String(url), init))
    if (ok) broadcast(CH.STORAGE_CHANGED)
    return ok
  })
  ipcMain.handle(CH.BOOK_CANCEL, () => books.cancel())
  ipcMain.handle(CH.BOOK_REMOVE, (_e, id: string) => {
    books.remove(id)
    if (getSettings().activeBook === id) broadcast(CH.SETTINGS_CHANGED, setSettings({ activeBook: '' }))
    broadcast(CH.STORAGE_CHANGED)
  })
  ipcMain.handle(CH.BOOK_PREVIEW, (_e, text: string) => preview(text))
  ipcMain.handle(CH.BOOK_CREATE, (_e, title: string, text: string) => {
    const id = books.create(title, preview(text).words)
    broadcast(CH.STORAGE_CHANGED)
    return id
  })
  ipcMain.handle(CH.BOOK_EXPORT, async (_e, id: string) => {
    const book = books.get(id)
    if (!book || !id.startsWith('personal-')) throw new Error('未找到该个人词表')
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: book.title.replace(/[^\p{L}\d -]/gu, '_') + '.csv', filters: [{ name: '词表', extensions: ['csv'] }]
    })
    if (!canceled && filePath) await writeFile(filePath, exportCsv(book.words))
  })
  ipcMain.handle(CH.BOOK_ANSWER, (_e, id: string, text: string, rating: Rating, mastered: boolean) => {
    const { activeBook, dailyNew } = getSettings()
    const word = books.get(id)?.index.get(text.toLowerCase())
    if (id !== activeBook || !word || ![1, 2, 3].includes(rating)) return null
    const entry = answerBook(word, rating, mastered, dailyNew)
    if (entry) broadcast(CH.ENTRIES_CHANGED)
    return entry
  })
}
