//! Connections to the cloud computer's own ports, all over one stream of bytes: the app's end
//! (`Client`) and the computer's (`serve`, in `nyxs-remote tunnel`, which includes this file). The
//! format is in docs/nube-spec.md, "Túneles de la vista previa".
//!
//! A frame is `id: u32 | kind: u8 | length: u32 | payload`, big endian. The app gives each
//! connection an `id`, never used twice.
//!
//! | kind | from | payload |
//! |---|---|---|
//! | 0 hello | computer | the format's version, 1 byte; first frame, `id` 0 |
//! | 1 open | app | port, `u16` |
//! | 2 data | both | up to 64 KB |
//! | 3 window | both | bytes taken since the last one, `u32`: as many more may be sent |
//! | 4 end | both | none: nothing more from this side, the other may go on |
//! | 5 reset | both | why, 1 byte: both directions are over |
//!
//! Each side starts with `WINDOW` bytes to send per connection, so one nobody reads holds that
//! much and stops, while the others go on.

use std::collections::HashMap;
use std::future::Future;
use std::io;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, Notify, Semaphore};
use tokio::time::timeout;

const VERSION: u8 = 1;
const WINDOW: usize = 512 * 1024;
const MAX_DATA: usize = 64 * 1024;
/// Connections at once. Past them the app's wait for their turn; a page with many resources
/// opens six per address, and one for hot reload.
const MAX_CONNECTIONS: usize = 64;
/// Data frames waiting for the stream, of every connection: what an urgent one waits behind.
const MAX_WAITING: usize = 8;
/// For a port that neither takes nor refuses the connection.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

mod kind {
    pub const HELLO: u8 = 0;
    pub const OPEN: u8 = 1;
    pub const DATA: u8 = 2;
    pub const WINDOW: u8 = 3;
    pub const END: u8 = 4;
    pub const RESET: u8 = 5;
}

/// Why a connection was reset.
mod reason {
    /// The program at that end closed it without finishing.
    pub const ABORTED: u8 = 0;
    /// Nothing listens on the port, or it didn't answer.
    pub const REFUSED: u8 = 1;
    pub const TOO_MANY: u8 = 2;
    /// The other end didn't keep to the format.
    pub const PROTOCOL: u8 = 3;
}

#[derive(Debug, PartialEq)]
struct Frame {
    id: u32,
    kind: u8,
    data: Vec<u8>,
}

impl Frame {
    fn new(id: u32, kind: u8, data: &[u8]) -> Frame {
        Frame {
            id,
            kind,
            data: data.to_vec(),
        }
    }

    fn bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(9 + self.data.len());
        out.extend_from_slice(&self.id.to_be_bytes());
        out.push(self.kind);
        out.extend_from_slice(&(self.data.len() as u32).to_be_bytes());
        out.extend_from_slice(&self.data);
        out
    }
}

/// The next frame, or None when the stream ended between two.
async fn read_frame(input: &mut (impl AsyncRead + Unpin)) -> io::Result<Option<Frame>> {
    let mut head = [0u8; 9];
    if input.read(&mut head[..1]).await? == 0 {
        return Ok(None);
    }
    input.read_exact(&mut head[1..]).await?;
    let word = |at: usize| u32::from_be_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]);
    let len = word(5) as usize;
    if len > MAX_DATA {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("a tunnel frame of {len} bytes"),
        ));
    }
    let mut data = vec![0u8; len];
    input.read_exact(&mut data).await?;
    Ok(Some(Frame {
        id: word(0),
        kind: head[4],
        data,
    }))
}

/// Where frames go out. The urgent ones (every kind but `data` and `end`) never wait behind a
/// full queue of data, so whoever reads the stream can always send one without stopping.
#[derive(Clone)]
struct Out {
    urgent: mpsc::UnboundedSender<Frame>,
    data: mpsc::Sender<Frame>,
}

struct Outgoing {
    urgent: mpsc::UnboundedReceiver<Frame>,
    data: mpsc::Receiver<Frame>,
}

fn queue() -> (Out, Outgoing) {
    let (urgent, urgent_rx) = mpsc::unbounded_channel();
    let (data, data_rx) = mpsc::channel(MAX_WAITING);
    (
        Out { urgent, data },
        Outgoing {
            urgent: urgent_rx,
            data: data_rx,
        },
    )
}

async fn write_frames(mut from: Outgoing, mut to: impl AsyncWrite + Unpin) -> io::Result<()> {
    loop {
        let frame = tokio::select! {
            biased;
            Some(f) = from.urgent.recv() => f,
            Some(f) = from.data.recv() => f,
            else => return Ok(()),
        };
        to.write_all(&frame.bytes()).await?;
        if from.urgent.is_empty() && from.data.is_empty() {
            to.flush().await?;
        }
    }
}

/// How much a connection may still send.
struct Credit {
    left: Mutex<usize>,
    more: Notify,
}

impl Credit {
    /// Takes up to `most`, waiting while there is none.
    async fn take(&self, most: usize) -> usize {
        loop {
            {
                let mut left = lock(&self.left);
                let n = (*left).min(most);
                if n > 0 {
                    *left -= n;
                    return n;
                }
            }
            self.more.notified().await;
        }
    }

    fn give(&self, n: usize) {
        let mut left = lock(&self.left);
        *left = left.saturating_add(n).min(WINDOW);
        self.more.notify_one();
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

enum In {
    Data(Vec<u8>),
    End,
}

/// What the stream's reader needs of a connection.
struct Entry {
    inbox: mpsc::UnboundedSender<In>,
    credit: Arc<Credit>,
    /// Received and not written to the socket yet: the other end may not pass `WINDOW`.
    unread: Arc<AtomicUsize>,
    reset: Arc<Notify>,
}

/// A connection's own end of its `Entry`.
struct Conn {
    id: u32,
    inbox: mpsc::UnboundedReceiver<In>,
    credit: Arc<Credit>,
    unread: Arc<AtomicUsize>,
    reset: Arc<Notify>,
}

/// The connections of one stream.
struct Table {
    /// None once the stream ended.
    conns: Mutex<Option<HashMap<u32, Entry>>>,
    out: Out,
}

impl Table {
    fn new(out: Out) -> Arc<Table> {
        Arc::new(Table {
            conns: Mutex::new(Some(HashMap::new())),
            out,
        })
    }

    /// None when the stream ended, or `id` is already in use.
    fn add(&self, id: u32) -> Option<Conn> {
        let mut conns = lock(&self.conns);
        let conns = conns.as_mut()?;
        if conns.contains_key(&id) {
            return None;
        }
        let (tx, inbox) = mpsc::unbounded_channel();
        let credit = Arc::new(Credit {
            left: Mutex::new(WINDOW),
            more: Notify::new(),
        });
        let unread = Arc::new(AtomicUsize::new(0));
        let reset = Arc::new(Notify::new());
        conns.insert(
            id,
            Entry {
                inbox: tx,
                credit: credit.clone(),
                unread: unread.clone(),
                reset: reset.clone(),
            },
        );
        Some(Conn {
            id,
            inbox,
            credit,
            unread,
            reset,
        })
    }

    fn remove(&self, id: u32) -> Option<Entry> {
        lock(&self.conns).as_mut()?.remove(&id)
    }

    fn len(&self) -> usize {
        lock(&self.conns).as_ref().map_or(0, HashMap::len)
    }

    fn reset(&self, id: u32, why: u8) {
        let _ = self.out.urgent.send(Frame::new(id, kind::RESET, &[why]));
    }

    /// Hands a frame to its connection. It never waits: what a connection doesn't take stays in
    /// its inbox, which its window bounds. One for a connection already gone is dropped, as the
    /// two ends can finish it at the same time.
    fn dispatch(&self, frame: Frame) {
        let mut conns = lock(&self.conns);
        let Some(conns) = conns.as_mut() else { return };
        let Some(entry) = conns.get(&frame.id) else {
            return;
        };
        match frame.kind {
            kind::DATA => {
                let len = frame.data.len();
                if entry.unread.fetch_add(len, Ordering::AcqRel) + len > WINDOW {
                    entry.reset.notify_one();
                    conns.remove(&frame.id);
                    self.reset(frame.id, reason::PROTOCOL);
                } else {
                    let _ = entry.inbox.send(In::Data(frame.data));
                }
            }
            kind::WINDOW => {
                if let Ok(n) = <[u8; 4]>::try_from(frame.data.as_slice()) {
                    entry.credit.give(u32::from_be_bytes(n) as usize);
                }
            }
            kind::END => {
                let _ = entry.inbox.send(In::End);
            }
            kind::RESET => {
                entry.reset.notify_one();
                conns.remove(&frame.id);
            }
            // A kind of a later version, which this one can do without.
            _ => {}
        }
    }

    /// The stream ended: so does every connection.
    fn close(&self) {
        for (_, entry) in lock(&self.conns).take().into_iter().flatten() {
            entry.reset.notify_one();
        }
    }

    /// Carries one connection until both directions end.
    async fn carry(&self, conn: Conn, mut stream: TcpStream) {
        let Conn {
            id,
            mut inbox,
            credit,
            unread,
            reset,
        } = conn;
        let finished = {
            let (mut from, mut to) = stream.split();
            let up = async {
                let mut buf = vec![0u8; MAX_DATA];
                loop {
                    let most = credit.take(MAX_DATA).await;
                    let n = from.read(&mut buf[..most]).await?;
                    credit.give(most - n);
                    let (kind, data) = match n {
                        0 => (kind::END, &[][..]),
                        n => (kind::DATA, &buf[..n]),
                    };
                    let sent = self.out.data.send(Frame::new(id, kind, data)).await;
                    sent.map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                    if n == 0 {
                        return io::Result::Ok(());
                    }
                }
            };
            let down = async {
                let mut taken = 0;
                loop {
                    let data = match inbox.recv().await {
                        Some(In::Data(data)) => data,
                        Some(In::End) => break,
                        // Reset, or the stream ended: what came so far isn't all there was.
                        None => return Err(io::ErrorKind::ConnectionReset.into()),
                    };
                    to.write_all(&data).await?;
                    unread.fetch_sub(data.len(), Ordering::AcqRel);
                    taken += data.len();
                    // Not on each frame, and well before the other end runs out.
                    if taken >= WINDOW / 4 {
                        let n = (taken as u32).to_be_bytes();
                        let _ = self.out.urgent.send(Frame::new(id, kind::WINDOW, &n));
                        taken = 0;
                    }
                }
                to.shutdown().await
            };
            tokio::select! {
                done = async { tokio::try_join!(up, down) } => done.is_ok(),
                _ = reset.notified() => false,
            }
        };
        // Still there: the other end didn't end it, so it's told.
        let known = self.remove(id).is_some();
        if !finished {
            if known {
                self.reset(id, reason::ABORTED);
            }
            // The program sees it broken instead of complete: half a file isn't the file.
            let _ = stream.set_zero_linger();
        }
    }
}

/// The app's end.
#[derive(Clone)]
pub struct Client {
    table: Arc<Table>,
    next: Arc<AtomicU32>,
    turns: Arc<Semaphore>,
}

impl Client {
    /// Waits for the computer's end to say hello, and answers with the client and what moves its
    /// bytes, which ends with the stream.
    pub async fn start<R, W>(
        mut input: R,
        output: W,
    ) -> io::Result<(Client, impl Future<Output = ()>)>
    where
        R: AsyncRead + Unpin,
        W: AsyncWrite + Unpin,
    {
        let wrong = |what: String| io::Error::new(io::ErrorKind::InvalidData, what);
        match read_frame(&mut input).await? {
            Some(f) if f.kind == kind::HELLO && f.data.first() == Some(&VERSION) => {}
            Some(f) if f.kind == kind::HELLO => {
                return Err(wrong(format!("the tunnel speaks version {:?}", f.data)))
            }
            Some(_) => return Err(wrong("the tunnel didn't say hello".into())),
            None => return Err(io::ErrorKind::UnexpectedEof.into()),
        }
        let (out, outgoing) = queue();
        let client = Client {
            table: Table::new(out),
            next: Arc::new(AtomicU32::new(1)),
            turns: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
        };
        let table = client.table.clone();
        let run = async move {
            let read = async {
                while let Ok(Some(frame)) = read_frame(&mut input).await {
                    table.dispatch(frame);
                }
            };
            tokio::select! {
                _ = read => {}
                _ = write_frames(outgoing, output) => {}
            }
            table.close();
        };
        Ok((client, run))
    }

    pub fn is_open(&self) -> bool {
        lock(&self.table.conns).is_some()
    }

    /// Carries `stream` to `port` on the computer until it ends, once there is room for it.
    pub async fn forward(&self, stream: TcpStream, port: u16) {
        let Ok(_turn) = self.turns.acquire().await else {
            return;
        };
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let Some(conn) = self.table.add(id) else {
            let _ = stream.set_zero_linger();
            return;
        };
        // What the program sends goes right after, without waiting for the port to answer.
        let open = Frame::new(id, kind::OPEN, &port.to_be_bytes());
        let _ = self.table.out.urgent.send(open);
        let _ = stream.set_nodelay(true);
        self.table.carry(conn, stream).await;
    }
}

/// The computer's end, until the stream ends. It only reaches the computer's own ports.
pub async fn serve<R, W>(mut input: R, output: W)
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let (out, outgoing) = queue();
    let _ = out.urgent.send(Frame::new(0, kind::HELLO, &[VERSION]));
    let table = Table::new(out);
    let read = async {
        while let Ok(Some(frame)) = read_frame(&mut input).await {
            if frame.kind != kind::OPEN {
                table.dispatch(frame);
                continue;
            }
            let id = frame.id;
            let port = <[u8; 2]>::try_from(frame.data.as_slice()).map_or(0, u16::from_be_bytes);
            if table.len() >= MAX_CONNECTIONS {
                table.reset(id, reason::TOO_MANY);
                continue;
            }
            let Some(conn) = table.add(id) else {
                table.reset(id, reason::PROTOCOL);
                continue;
            };
            let table = table.clone();
            tokio::spawn(async move {
                let reset = conn.reset.clone();
                let stream = tokio::select! {
                    s = connect(port) => s,
                    _ = reset.notified() => return,
                };
                match stream {
                    Some(stream) => table.carry(conn, stream).await,
                    None => {
                        if table.remove(id).is_some() {
                            table.reset(id, reason::REFUSED);
                        }
                    }
                }
            });
        }
    };
    tokio::select! {
        _ = read => {}
        _ = write_frames(outgoing, output) => {}
    }
    table.close();
}

/// `localhost:<port>`, which a server may have opened in IPv4 or in IPv6 only.
async fn connect(port: u16) -> Option<TcpStream> {
    for host in ["127.0.0.1", "::1"] {
        if let Ok(Ok(stream)) = timeout(CONNECT_TIMEOUT, TcpStream::connect((host, port))).await {
            let _ = stream.set_nodelay(true);
            return Some(stream);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{duplex, split, DuplexStream};
    use tokio::net::TcpListener;

    const PATIENCE: Duration = Duration::from_secs(30);

    async fn soon<T>(what: &str, f: impl Future<Output = T>) -> T {
        timeout(PATIENCE, f)
            .await
            .unwrap_or_else(|_| panic!("{what}: it hung"))
    }

    /// A client joined to a computer, through a pipe much smaller than a window.
    async fn joined() -> Client {
        let (app, computer) = duplex(16 * 1024);
        let (r, w) = split(computer);
        tokio::spawn(serve(r, w));
        let (r, w) = split(app);
        let (client, run) = Client::start(r, w).await.unwrap();
        tokio::spawn(run);
        client
    }

    async fn listen() -> (TcpListener, u16) {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        (l, port)
    }

    /// A program's connection through the tunnel to `port`.
    async fn through(client: &Client, port: u16) -> TcpStream {
        let (l, here) = listen().await;
        let program = TcpStream::connect(("127.0.0.1", here)).await.unwrap();
        let (accepted, _) = l.accept().await.unwrap();
        let client = client.clone();
        tokio::spawn(async move { client.forward(accepted, port).await });
        program
    }

    /// Sends back what it gets.
    async fn echo_server() -> u16 {
        let (l, port) = listen().await;
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                tokio::spawn(async move {
                    let (mut r, mut w) = s.split();
                    let _ = tokio::io::copy(&mut r, &mut w).await;
                    let _ = w.shutdown().await;
                });
            }
        });
        port
    }

    fn noise(len: usize, seed: usize) -> Vec<u8> {
        (0..len).map(|i| (i * 31 + i / 251 + seed) as u8).collect()
    }

    async fn round_trip(client: &Client, port: u16, sent: Vec<u8>) {
        let (mut r, mut w) = through(client, port).await.into_split();
        let expected = sent.clone();
        let write = tokio::spawn(async move {
            w.write_all(&sent).await.unwrap();
            w.shutdown().await.unwrap();
        });
        let mut back = Vec::new();
        soon("round trip", r.read_to_end(&mut back)).await.unwrap();
        write.await.unwrap();
        assert!(back == expected, "it came back changed");
    }

    #[tokio::test]
    async fn many_connections_at_once_keep_their_bytes() {
        let client = joined().await;
        let port = echo_server().await;
        let all: Vec<_> = (0..8)
            .map(|i| {
                let client = client.clone();
                tokio::spawn(async move {
                    // Several windows long, and sizes that fall on no limit.
                    round_trip(&client, port, noise(2_000_003 + i * 7, i)).await;
                })
            })
            .collect();
        for one in all {
            one.await.unwrap();
        }
        round_trip(&client, port, Vec::new()).await;
        soon("the table keeps what ended", async {
            while client.table.len() > 0 {
                tokio::task::yield_now().await;
            }
        })
        .await;
    }

    #[tokio::test]
    async fn a_server_answers_after_the_other_side_finished() {
        let client = joined().await;
        let (l, port) = listen().await;
        let mut program = through(&client, port).await;
        program.write_all(b"question").await.unwrap();
        program.shutdown().await.unwrap();
        let (mut server, _) = l.accept().await.unwrap();
        let mut got = Vec::new();
        soon("no end", server.read_to_end(&mut got)).await.unwrap();
        assert_eq!(got, b"question");
        server.write_all(b"answer").await.unwrap();
        drop(server);
        let mut answer = Vec::new();
        soon("no answer", program.read_to_end(&mut answer))
            .await
            .unwrap();
        assert_eq!(answer, b"answer");
    }

    #[tokio::test]
    async fn a_port_nobody_listens_on_breaks_the_connection() {
        let client = joined().await;
        // Port 0 can't have a server, unlike a number just let go, which another test may get.
        let mut program = through(&client, 0).await;
        let _ = program.write_all(b"hello?").await;
        let mut buf = [0u8; 1];
        let read = soon("no refusal", program.read(&mut buf)).await;
        assert!(read.is_err(), "it looked like a complete answer: {read:?}");
        round_trip(&client, echo_server().await, noise(1000, 0)).await;
    }

    #[tokio::test]
    async fn a_connection_cut_in_half_is_seen_as_cut_on_the_other_end() {
        let client = joined().await;
        let (l, port) = listen().await;
        // Cut by the program.
        let mut program = through(&client, port).await;
        program.write_all(b"half").await.unwrap();
        let (mut server, _) = l.accept().await.unwrap();
        let mut half = [0u8; 4];
        server.read_exact(&mut half).await.unwrap();
        program.set_zero_linger().unwrap();
        drop(program);
        let mut buf = [0u8; 1];
        assert!(soon("the server waits", server.read(&mut buf))
            .await
            .is_err());
        // Cut by the server.
        let mut program = through(&client, port).await;
        program.write_all(b"half").await.unwrap();
        let (mut server, _) = l.accept().await.unwrap();
        server.read_exact(&mut half).await.unwrap();
        server.set_zero_linger().unwrap();
        drop(server);
        assert!(soon("the program waits", program.read(&mut buf))
            .await
            .is_err());
    }

    #[tokio::test]
    async fn one_nobody_reads_stops_and_lets_the_others_go_on() {
        const TOTAL: usize = 64 * 1024 * 1024;
        let client = joined().await;
        let (l, port) = listen().await;
        let mut stuck = through(&client, port).await;
        let (mut server, _) = l.accept().await.unwrap();
        let written = Arc::new(AtomicUsize::new(0));
        let count = written.clone();
        tokio::spawn(async move {
            let chunk = noise(64 * 1024, 0);
            while count.load(Ordering::Relaxed) < TOTAL {
                server.write_all(&chunk).await.unwrap();
                count.fetch_add(chunk.len(), Ordering::Relaxed);
            }
        });
        let echo = echo_server().await;
        for i in 0..20 {
            round_trip(&client, echo, noise(700_000, i)).await;
        }
        let held = written.load(Ordering::Relaxed);
        assert!(held < TOTAL / 2, "{held} bytes taken with nobody reading");
        // And it goes on once someone does.
        let mut got = 0;
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            match soon("it never went on", stuck.read(&mut buf))
                .await
                .unwrap()
            {
                0 => break,
                n => got += n,
            }
        }
        assert_eq!(got, TOTAL);
    }

    #[tokio::test]
    async fn past_the_most_connections_the_next_waits_its_turn() {
        let client = joined().await;
        let echo = echo_server().await;
        let mut open = Vec::new();
        for _ in 0..MAX_CONNECTIONS {
            let mut s = through(&client, echo).await;
            s.write_all(b"x").await.unwrap();
            let mut buf = [0u8; 1];
            soon("not open", s.read_exact(&mut buf)).await.unwrap();
            open.push(s);
        }
        let mut next = through(&client, echo).await;
        next.write_all(b"y").await.unwrap();
        let mut buf = [0u8; 1];
        let early = timeout(Duration::from_millis(100), next.read_exact(&mut buf)).await;
        assert!(early.is_err(), "it got in past the limit");
        drop(open.pop());
        soon("its turn never came", next.read_exact(&mut buf))
            .await
            .unwrap();
        assert_eq!(&buf, b"y");
    }

    /// The computer's end on its own, spoken to by hand.
    async fn raw() -> DuplexStream {
        let (mut app, computer) = duplex(64 * 1024);
        let (r, w) = split(computer);
        tokio::spawn(serve(r, w));
        let hello = read_frame(&mut app).await.unwrap().unwrap();
        assert_eq!(hello, Frame::new(0, kind::HELLO, &[VERSION]));
        app
    }

    #[tokio::test]
    async fn the_computer_holds_an_app_that_breaks_the_rules() {
        let (l, port) = listen().await;
        let mut app = raw().await;
        let open = |id| Frame::new(id, kind::OPEN, &port.to_be_bytes()).bytes();
        for id in 1..=MAX_CONNECTIONS as u32 {
            app.write_all(&open(id)).await.unwrap();
        }
        let mut servers = Vec::new();
        for _ in 0..MAX_CONNECTIONS {
            servers.push(soon("not opened", l.accept()).await.unwrap().0);
        }
        app.write_all(&open(900)).await.unwrap();
        let no = soon("no answer", read_frame(&mut app)).await.unwrap();
        assert_eq!(no, Some(Frame::new(900, kind::RESET, &[reason::TOO_MANY])));
        // The same number twice.
        app.write_all(&Frame::new(1, kind::RESET, &[0]).bytes())
            .await
            .unwrap();
        app.write_all(&open(2)).await.unwrap();
        let no = soon("no answer", read_frame(&mut app)).await.unwrap();
        assert_eq!(no, Some(Frame::new(2, kind::RESET, &[reason::PROTOCOL])));
        // A kind it doesn't know, and one for a connection it never had, are passed over.
        for odd in [
            Frame::new(3, 77, b"later"),
            Frame::new(5000, kind::DATA, b"?"),
        ] {
            app.write_all(&odd.bytes()).await.unwrap();
        }
        // More than the window on a connection whose server reads nothing: only it is ended.
        let data = Frame::new(4, kind::DATA, &vec![0u8; MAX_DATA]).bytes();
        let (mut from, mut to) = split(app);
        tokio::spawn(async move {
            while to.write_all(&data).await.is_ok() {
                tokio::task::yield_now().await;
            }
        });
        let no = loop {
            let f = soon("it took everything", read_frame(&mut from))
                .await
                .unwrap()
                .unwrap();
            if f.kind != kind::WINDOW {
                break f;
            }
        };
        assert_eq!(no, Frame::new(4, kind::RESET, &[reason::PROTOCOL]));
    }

    #[tokio::test]
    async fn the_end_of_the_stream_ends_every_connection() {
        let (app, computer) = duplex(64 * 1024);
        let (r, w) = split(computer);
        let end = tokio::spawn(serve(r, w));
        let (r, w) = split(app);
        let (client, run) = Client::start(r, w).await.unwrap();
        tokio::spawn(run);
        let (l, port) = listen().await;
        let mut program = through(&client, port).await;
        let _server = soon("not opened", l.accept()).await.unwrap();
        assert!(client.is_open());
        end.abort();
        let mut buf = [0u8; 1];
        assert!(soon("still open", program.read(&mut buf)).await.is_err());
        assert!(!client.is_open());
        // One that comes late is turned away instead of left waiting.
        let mut late = through(&client, port).await;
        assert!(!matches!(
            soon("left waiting", late.read(&mut buf)).await,
            Ok(1)
        ));
    }

    #[tokio::test]
    async fn a_stream_that_isnt_a_tunnel_is_refused() {
        for wrong in [
            &b"nyxs-remote 0.8: started by Nyxs over SSH\n"[..],
            &[0, 0, 0, 0, kind::HELLO, 0, 0, 0, 1, 99],
            b"",
        ] {
            let (app, mut other) = duplex(1024);
            other.write_all(wrong).await.unwrap();
            drop(other);
            let (r, w) = split(app);
            assert!(Client::start(r, w).await.is_err());
        }
    }
}
