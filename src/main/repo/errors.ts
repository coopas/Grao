/** Linha que não existe mais (categoria, conta ou lançamento apagado ou nunca criado). */
export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} não encontrado(a)`)
    this.name = 'NotFoundError'
  }
}

/** Categoria de destino da exclusão que não serve: outro tipo, a própria categoria, uma descendente ou inexistente. */
export class InvalidDestinationError extends Error {
  constructor() {
    super('Categoria de destino inválida')
    this.name = 'InvalidDestinationError'
  }
}
