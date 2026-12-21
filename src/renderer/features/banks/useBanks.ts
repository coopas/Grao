import { useQuery } from '@tanstack/react-query'
import { grao } from '../../api'
import { queryClient } from '../../queries'

// Os logos dos bancos baixados (Configurações › Bancos). As consultas usam o cliente único direto, sem depender do
// provedor: o `Art` as usa em qualquer lugar. Erro (ou ponte sem o grupo `banks`) vale como nenhum logo.

export const bankKeys = {
  available: ['banks', 'available'] as const,
  logo: (id: string) => ['banks', 'logo', id] as const
}

const NONE: ReadonlySet<string> = new Set()

/** Os ids dos bancos com logo baixado (vazio enquanto carrega e em erro). */
export function useAvailableBanks(): ReadonlySet<string> {
  const q = useQuery(
    {
      queryKey: bankKeys.available,
      queryFn: async () => new Set(await grao.banks.available()) as ReadonlySet<string>,
      staleTime: Infinity,
      // Leitura local: falhar já vale como "sem logo", e repetir só atrasaria quem espera a releitura (`invalidateAll`).
      retry: false
    },
    queryClient
  )
  return q.data ?? NONE
}

/** O logo como `data:` URL, pronto para um `<img>`; null sem logo, enquanto carrega e em erro. */
export function useBankLogo(id: string | null): string | null {
  const q = useQuery(
    {
      queryKey: bankKeys.logo(id ?? ''),
      queryFn: async () => {
        const svg = await grao.banks.logo(id as string)
        return svg === null ? null : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
      },
      enabled: id !== null,
      staleTime: Infinity,
      // Leitura local: falhar já vale como "sem logo", e repetir só atrasaria quem espera a releitura (`invalidateAll`).
      retry: false
    },
    queryClient
  )
  return q.data ?? null
}

/** Depois de baixar ou apagar: relê a lista e os logos. */
export function invalidateBanks(): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: ['banks'] })
}
