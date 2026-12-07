import type { Db } from './connection'
import type { CategoryKind } from '../../shared/types'

// [nome exibido, chave da arte sem o prefixo `categorias/`]
const DESPESAS: [string, string][] = [
  ['Mercado', 'mercado'], ['Restaurante', 'restaurante'], ['Delivery', 'delivery'],
  ['Transporte', 'transporte'], ['Combustível', 'combustivel'], ['Carro', 'carro'],
  ['Moradia', 'moradia'], ['Aluguel', 'aluguel'], ['Contas de casa', 'contas-de-casa'],
  ['Internet e telefone', 'internet-telefone'], ['Saúde', 'saude'], ['Farmácia', 'farmacia'],
  ['Educação', 'educacao'], ['Lazer', 'lazer'], ['Viagem', 'viagem'],
  ['Assinaturas', 'assinaturas'], ['Compras', 'compras'], ['Roupas', 'roupas'],
  ['Pets', 'pets'], ['Presentes', 'presentes'], ['Cuidados pessoais', 'cuidados-pessoais'],
  ['Academia', 'academia'], ['Impostos e taxas', 'impostos-taxas'], ['Outros', 'outros-despesa']
]
const RECEITAS: [string, string][] = [
  ['Salário', 'salario'], ['Freelance', 'freelance'], ['Rendimentos', 'rendimentos'],
  ['Presente recebido', 'presente-recebido'], ['Reembolso', 'reembolso'], ['Venda', 'venda'],
  ['Aluguel recebido', 'aluguel-recebido'], ['Outros', 'outros-receita']
]

export function seedCategories(db: Db): void {
  const insert = (kind: CategoryKind, [name, art]: [string, string]) =>
    db.run('INSERT INTO categories (name, kind, art_key) VALUES (?, ?, ?)', name, kind, `categorias/${art}`)
  DESPESAS.forEach(c => insert('despesa', c))
  RECEITAS.forEach(c => insert('receita', c))
}
