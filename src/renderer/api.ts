import type { GraoApi } from '@shared/api'

/** A ponte para o banco, exposta pelo preload. Toda tela fala com o app só por aqui. */
export const grao: GraoApi = window.grao
