import { Overlay, type OverlayProps } from './Overlay'

/**
 * Gaveta lateral à direita (no celular, a folha que sobe de baixo), sobre fundo escurecido. O corpo rola entre o
 * cabeçalho e o rodapé fixo; com o corpo rolado, o cabeçalho ganha uma divisória com sombra, e o rodapé ganha a
 * sombra enquanto ainda há conteúdo abaixo.
 */
export function Drawer(props: OverlayProps) {
  return <Overlay kind="drawer" {...props} />
}
