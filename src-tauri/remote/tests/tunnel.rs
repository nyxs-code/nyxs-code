//! `nyxs-remote tunnel` as the cloud computer runs it, spoken to by hand: the frames on its
//! stdin and stdout are the format of docs/nube-spec.md, byte for byte.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::{ChildStdout, Command, Stdio};

const OPEN: u8 = 1;
const DATA: u8 = 2;
const END: u8 = 4;
const RESET: u8 = 5;

fn frame(id: u32, kind: u8, data: &[u8]) -> Vec<u8> {
    let mut out = id.to_be_bytes().to_vec();
    out.push(kind);
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(data);
    out
}

fn next(out: &mut ChildStdout) -> (u32, u8, Vec<u8>) {
    let mut head = [0u8; 9];
    out.read_exact(&mut head).unwrap();
    let mut data = vec![0u8; u32::from_be_bytes(head[5..].try_into().unwrap()) as usize];
    out.read_exact(&mut data).unwrap();
    (
        u32::from_be_bytes(head[..4].try_into().unwrap()),
        head[4],
        data,
    )
}

#[test]
fn it_reaches_the_ports_of_its_own_computer() {
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = server.local_addr().unwrap().port();
    let mut tunnel = Command::new(env!("CARGO_BIN_EXE_nyxs-remote"))
        .arg("tunnel")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut to = tunnel.stdin.take().unwrap();
    let mut from = tunnel.stdout.take().unwrap();
    assert_eq!(next(&mut from), (0, 0, vec![1]), "the version, first");

    // The request goes with the opening, and the end of what is sent right behind.
    to.write_all(&frame(7, OPEN, &port.to_be_bytes())).unwrap();
    to.write_all(&frame(7, DATA, b"ping")).unwrap();
    to.write_all(&frame(7, END, b"")).unwrap();
    to.flush().unwrap();
    let (mut taken, _) = server.accept().unwrap();
    let mut asked = Vec::new();
    taken.read_to_end(&mut asked).unwrap();
    assert_eq!(asked, b"ping");
    taken.write_all(b"pong").unwrap();
    drop(taken);
    assert_eq!(next(&mut from), (7, DATA, b"pong".to_vec()));
    assert_eq!(next(&mut from), (7, END, Vec::new()));

    // Nothing there: refused, and the tunnel goes on.
    to.write_all(&frame(8, OPEN, &0u16.to_be_bytes())).unwrap();
    to.flush().unwrap();
    assert_eq!(next(&mut from), (8, RESET, vec![1]));

    // The app left: so does it.
    drop(to);
    assert!(tunnel.wait().unwrap().success());
}
