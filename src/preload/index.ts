import { contextBridge } from 'electron'

// Provisório: a API real entra na Tarefa 7.
contextBridge.exposeInMainWorld('grao', { ping: () => 'pong' })
