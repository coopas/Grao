import { Overlay, type OverlayProps } from './Overlay'

/**
 * Janela central sobre fundo escurecido (no celular, a folha que sobe de baixo). Com conteúdo longo numa janela
 * baixa, só o corpo rola: o cabeçalho e o rodapé (quando há) ficam à vista, como na gaveta.
 */
export function Modal(props: OverlayProps) {
  return <Overlay kind="modal" {...props} />
}
