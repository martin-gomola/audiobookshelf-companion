import 'fake-indexeddb/auto'

import { openDB } from 'idb'
import { describe, expect, it, vi } from 'vitest'

import { IndexedDbOfflineStorage, type IndexedDbMigration } from '../src/index.ts'

describe('IndexedDbOfflineStorage migration cleanup', () => {
  it('cleans legacy stores even when the migration marker already exists', async () => {
    const databaseName = `offline-migration-${crypto.randomUUID()}`
    const database = await openDB(databaseName, 1, {
      upgrade(db) {
        db.createObjectStore('assets', { keyPath: 'id' })
        db.createObjectStore('chunks', { keyPath: ['assetId', 'start'] })
        db.createObjectStore('objects', { keyPath: 'assetId' })
        db.createObjectStore('migrations', { keyPath: 'id' })
        db.createObjectStore('legacy-books', { keyPath: 'id' })
        db.createObjectStore('legacy-blobs', { keyPath: 'id' })
      },
    })
    await database.put('migrations', { id: 'v1', completedAt: 1 })
    await database.put('legacy-books', { id: 'book-1' })
    await database.put('legacy-blobs', { id: 'track-1', data: new Uint8Array([1, 2, 3]).buffer })
    database.close()

    const cleanup = vi.fn(async (db) => {
      const transaction = db.transaction(['legacy-books', 'legacy-blobs'], 'readwrite')
      await Promise.all([
        transaction.objectStore('legacy-books').clear(),
        transaction.objectStore('legacy-blobs').clear(),
      ])
      await transaction.done
    })
    const migration: IndexedDbMigration & { cleanup: typeof cleanup } = {
      id: 'v1',
      migrate: vi.fn(async () => ({})),
      cleanup,
    }
    const storage = new IndexedDbOfflineStorage({
      databaseName,
      version: 1,
      assetStoreName: 'assets',
      chunkStoreName: 'chunks',
      objectStoreName: 'objects',
      migrationStoreName: 'migrations',
      migration,
    })

    await storage.listAssets()

    const verificationDatabase = await openDB(databaseName, 1)
    expect(cleanup).toHaveBeenCalledOnce()
    expect(await verificationDatabase.count('legacy-books')).toBe(0)
    expect(await verificationDatabase.count('legacy-blobs')).toBe(0)
    verificationDatabase.close()
  })
})
