//! A rede: quem pode conectar (só endereços da rede local) e o endereço deste PC na rede, para o QR.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, UdpSocket};

/// Um endereço da rede local: IPv4 privado (10/8, 172.16/12, 192.168/16), link-local (169.254/16), o próprio PC
/// (127/8), e os equivalentes em IPv6 (fc00::/7, fe80::/10, ::1 e o IPv4 mapeado). Qualquer outro é recusado.
pub fn is_local(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_local_v4(v4),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => is_local_v4(v4),
            None => is_local_v6(v6),
        },
    }
}

fn is_local_v4(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_link_local() || ip.is_loopback()
}

fn is_local_v6(ip: Ipv6Addr) -> bool {
    let first = ip.segments()[0];
    ip.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
}

/// O IPv4 deste PC na rede local: o da interface da rota padrão. "Conectar" um soquete UDP só escolhe a rota,
/// nada é enviado. `None` sem rede.
pub fn local_ipv4() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(10, 254, 254, 254), 9)).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_unspecified() => Some(ip),
        _ => None,
    }
}

/// O endereço que o celular abre: `http://<ip>:<porta>/#t=<token>` (o token vai no fragmento, que o navegador
/// não manda para o servidor nem guarda nos registros de acesso).
pub fn pairing_url(ip: Ipv4Addr, port: u16, token: &str) -> String {
    format!("http://{ip}:{port}/#t={token}")
}

/// Compara dois textos sem parar na primeira diferença (o tempo não conta quanto do token acertou).
pub fn same_secret(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}
