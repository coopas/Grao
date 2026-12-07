import { expect, test } from 'vitest'
import { getSetting, setSetting } from '../../../src/main/repo/settings'
import { makeEnv } from './fixtures'

test('configuração ausente é null; set grava e sobrescreve', () => {
  const { db } = makeEnv()
  expect(getSetting(db, 'tema')).toBeNull()
  setSetting(db, 'tema', 'escuro')
  expect(getSetting(db, 'tema')).toBe('escuro')
  setSetting(db, 'tema', 'claro')
  expect(getSetting(db, 'tema')).toBe('claro')
})
