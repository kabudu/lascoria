//! The portal grants observation of one compositor-selected window. The
//! screen cast stream has no corresponding desktop input authority.
use ashpd::desktop::{
    PersistMode,
    screencast::{CursorMode, Screencast, SelectSourcesOptions, SourceType, Stream},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::StreamExt;
use gst::prelude::*;
use gstreamer as gst;
use gstreamer_app::AppSink;
use gstreamer_video::{VideoCropMeta, VideoFormat, VideoFrameExt, VideoFrameRef, VideoInfo};
use std::{
    os::fd::{AsRawFd, OwnedFd},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::sync::{mpsc, oneshot, watch};
use uuid::Uuid;

const UNAVAILABLE: &str = "This desktop could not share a window.";
const MAX_JPEG: usize = 45_000;

type Frame = oneshot::Sender<Option<String>>;
struct Lease {
    id: Uuid,
    cancel: Option<oneshot::Sender<()>>,
    frames: mpsc::Sender<Frame>,
    closed: watch::Receiver<bool>,
}
static LEASE: Mutex<Option<Lease>> = Mutex::new(None);

pub(super) fn is_wayland() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var("XDG_SESSION_TYPE").as_deref() == Ok("wayland")
}

pub(super) fn supported() -> bool {
    std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some()
}

fn capture_available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        gst::init().is_ok()
            && ["videorate", "appsink"]
                .iter()
                .all(|name| gst::ElementFactory::find(name).is_some())
            && gst::ElementFactory::make("pipewiresrc")
                .build()
                .is_ok_and(|source| source.has_property("keepalive-time"))
    })
}

fn single_window(streams: &[Stream]) -> Option<&Stream> {
    match streams {
        [stream]
            if stream.source_type() == Some(SourceType::WINDOW)
                && stream.pipe_wire_node_id() != 0 =>
        {
            Some(stream)
        }
        _ => None,
    }
}

pub(super) async fn pick(id: Uuid) -> Result<Option<String>, String> {
    let (cancel, cancelled) = oneshot::channel();
    let (ready, started) = oneshot::channel();
    let (frames, requests) = mpsc::channel(1);
    let (closed, closing) = watch::channel(false);
    tokio::time::timeout(Duration::from_secs(4), async {
        loop {
            let mut previous = {
                let mut slot = LEASE.lock().map_err(|_| UNAVAILABLE)?;
                match slot.as_ref() {
                    Some(lease) if lease.cancel.is_some() => {
                        return Err("Stop sharing the current window first.");
                    }
                    Some(lease) => lease.closed.clone(),
                    None => {
                        *slot = Some(Lease {
                            id,
                            cancel: Some(cancel),
                            frames,
                            closed: closing,
                        });
                        return Ok(());
                    }
                }
            };
            // The compositor still owns the old stream until its teardown completes.
            previous
                .wait_for(|closed| *closed)
                .await
                .map_err(|_| UNAVAILABLE)?;
        }
    })
    .await
    .map_err(|_| "The previous share is still closing. Try again shortly.")??;
    tauri::async_runtime::spawn(async move {
        serve(id, cancelled, ready, requests).await;
        if let Ok(mut slot) = LEASE.lock()
            && slot.as_ref().is_some_and(|lease| lease.id == id)
        {
            *slot = None;
        }
        let _ = closed.send(true);
    });
    match tokio::time::timeout(Duration::from_secs(90), started).await {
        Ok(Ok(result)) => result
            .map(|name| name.map(str::to_owned))
            .map_err(str::to_owned),
        Ok(Err(_)) => Err(UNAVAILABLE.into()),
        Err(_) => Err("Window sharing timed out.".into()),
    }
}

async fn serve(
    id: Uuid,
    mut cancelled: oneshot::Receiver<()>,
    ready: oneshot::Sender<Result<Option<&'static str>, &'static str>>,
    mut requests: mpsc::Receiver<Frame>,
) {
    // A private connection makes the portal discard pending sessions if setup
    // is cancelled before CreateSession returns its handle.
    let setup = async {
        if !tokio::task::spawn_blocking(capture_available)
            .await
            .unwrap_or(false)
        {
            return Err("Window sharing requires a current GStreamer PipeWire plugin.");
        }
        let bus = ashpd::zbus::Connection::session()
            .await
            .map_err(|_| UNAVAILABLE)?;
        let portal = Screencast::with_connection(bus)
            .await
            .map_err(|_| UNAVAILABLE)?;
        let session = portal
            .create_session(Default::default())
            .await
            .map_err(|_| UNAVAILABLE)?;
        Ok((portal, session))
    };
    let (portal, session) = tokio::select! {
        biased;
        _ = &mut cancelled => return,
        result = setup => match result {
            Ok(value) => value,
            Err(error) => { let _ = ready.send(Err(error)); return; }
        },
    };
    let run = async {
        let mut closed = session.receive_closed().await.map_err(|_| UNAVAILABLE)?;
        let prepare = async {
            if !portal
                .available_source_types()
                .await
                .map_err(|_| UNAVAILABLE)?
                .contains(SourceType::WINDOW)
            {
                return Err("Your desktop does not offer single-window sharing.");
            }
            portal
                .select_sources(
                    &session,
                    SelectSourcesOptions::default()
                        .set_sources(SourceType::WINDOW)
                        .set_cursor_mode(CursorMode::HIDDEN)
                        .set_multiple(false)
                        .set_persist_mode(PersistMode::DoNot),
                )
                .await
                .map_err(|_| UNAVAILABLE)?;
            let response = match portal
                .start(&session, None, Default::default())
                .await
                .and_then(|request| request.response())
            {
                Ok(response) => response,
                Err(ashpd::Error::Response(ashpd::desktop::ResponseError::Cancelled)) => {
                    return Ok(None);
                }
                Err(_) => return Err(UNAVAILABLE),
            };
            let stream = single_window(response.streams())
                .ok_or("Your desktop did not return a single window.")?;
            let (node, serial) = (stream.pipe_wire_node_id(), stream.pipewire_serial());
            let fd = portal
                .open_pipe_wire_remote(&session, Default::default())
                .await
                .map_err(|_| UNAVAILABLE)?;
            let capture = tokio::task::spawn_blocking(move || Capture::start(fd, node, serial))
                .await
                .ok()
                .flatten()
                .ok_or(UNAVAILABLE)?;
            Ok(Some(Arc::new(capture)))
        };
        let opened = tokio::select! {
            biased;
            _ = &mut cancelled => Ok(None),
            result = prepare => result,
            _ = closed.next() => Ok(None),
        };
        let capture = match opened {
            Ok(Some(capture)) => capture,
            Ok(None) => {
                let _ = ready.send(Ok(None));
                return Ok(None);
            }
            Err(error) => {
                let _ = ready.send(Err(error));
                return Ok(None);
            }
        };
        if ready.send(Ok(Some("Shared window"))).is_ok() {
            loop {
                let request = tokio::select! {
                    biased;
                    _ = &mut cancelled => break,
                    _ = closed.next() => break,
                    request = requests.recv() => match request {
                        Some(request) => request,
                        None => break,
                    },
                };
                let snapshot = capture.clone();
                let job = tokio::task::spawn_blocking(move || snapshot.snapshot());
                let jpeg = tokio::select! {
                    biased;
                    _ = &mut cancelled => break,
                    _ = closed.next() => break,
                    result = job => result.ok().flatten(),
                };
                let ended = jpeg.is_none();
                let _ = request.send(jpeg);
                if ended {
                    break;
                }
            }
        }
        stop(id);
        Ok::<_, &'static str>(Some(capture))
    };
    let capture = run.await.ok().flatten();
    // Revoke the restricted remote before releasing the media pipeline.
    let _ = tokio::time::timeout(Duration::from_secs(2), session.close()).await;
    if let Some(capture) = capture {
        let _ = tokio::task::spawn_blocking(move || drop(capture)).await;
    }
}

pub(super) fn active(id: Uuid) -> bool {
    LEASE.lock().is_ok_and(|slot| {
        slot.as_ref()
            .is_some_and(|lease| lease.id == id && lease.cancel.is_some())
    })
}

pub(super) async fn frame(id: Uuid) -> Result<Option<String>, String> {
    let (reply, result) = oneshot::channel();
    let frames = LEASE
        .lock()
        .map_err(|_| UNAVAILABLE)?
        .as_ref()
        .filter(|lease| lease.id == id && lease.cancel.is_some())
        .map(|lease| lease.frames.clone());
    let Some(frames) = frames else {
        return Ok(None);
    };
    frames.try_send(reply).map_err(|_| UNAVAILABLE)?;
    let frame = tokio::time::timeout(Duration::from_secs(3), result)
        .await
        .map_err(|_| "The shared window did not respond.")?
        .map_err(|_| UNAVAILABLE)?;
    Ok(frame.filter(|_| active(id)))
}

pub(super) fn stop(id: Uuid) {
    if let Ok(mut slot) = LEASE.lock()
        && let Some(lease) = slot.as_mut().filter(|lease| lease.id == id)
        && let Some(cancel) = lease.cancel.take()
    {
        let _ = cancel.send(());
    }
}

struct Capture {
    pipeline: gst::Pipeline,
    sink: AppSink,
    // pipewiresrc duplicates the borrowed descriptor when connecting. Keep
    // the original valid until the pipeline has reached the Null state.
    _fd: OwnedFd,
}

impl Capture {
    fn start(fd: OwnedFd, node: u32, serial: Option<u64>) -> Option<Self> {
        let source = gst::ElementFactory::make("pipewiresrc").build().ok()?;
        source.set_property("fd", fd.as_raw_fd());
        source.set_property("keepalive-time", 500i32);
        if let Some(serial) = serial
            && source.has_property("target-object")
        {
            source.set_property("target-object", serial.to_string());
        } else if source.has_property("path") {
            // The connection can see only the one node granted by the portal.
            source.set_property("path", node.to_string());
        } else {
            return None;
        }
        let limit = gst::ElementFactory::make("videorate")
            .property("drop-only", true)
            .property("max-rate", 5i32)
            .build()
            .ok()?;
        let caps = gst::Caps::builder("video/x-raw")
            .field(
                "format",
                gst::List::new([
                    "BGRx", "BGRA", "RGBx", "RGBA", "xRGB", "ARGB", "xBGR", "ABGR", "RGB", "BGR",
                ]),
            )
            .field("width", gst::IntRange::new(2, 4096))
            .field("height", gst::IntRange::new(2, 2160))
            .build();
        let sink = AppSink::builder()
            .caps(&caps)
            .max_buffers(1)
            .property("drop", true)
            .sync(false)
            .build();
        let pipeline = gst::Pipeline::new();
        let elements = [&source, &limit, sink.upcast_ref()];
        pipeline.add_many(elements).ok()?;
        gst::Element::link_many(elements).ok()?;
        let capture = Self {
            pipeline,
            sink,
            _fd: fd,
        };
        capture.pipeline.set_state(gst::State::Playing).ok()?;
        Some(capture)
    }

    fn snapshot(&self) -> Option<String> {
        let sample = self
            .sink
            .try_pull_sample(gst::ClockTime::from_mseconds(1600))?;
        let info = VideoInfo::from_caps(sample.caps()?).ok()?;
        let (width, height) = (info.width() as usize, info.height() as usize);
        if width < 2 || height < 2 || width.checked_mul(height)? > 12_000_000 {
            return None;
        }
        let buffer = sample.buffer()?;
        let frame = VideoFrameRef::from_buffer_ref_readable(buffer, &info).ok()?;
        let stride = usize::try_from(*frame.plane_stride().first()?).ok()?;
        let pixels = frame.plane_data(0).ok()?;
        // Read packed RGB directly so the capture backend's crop is preserved
        // and a colour conversion never touches the unused part of the surface.
        let (bytes, [red, green, blue], alpha) = match info.format() {
            VideoFormat::Bgrx => (4, [2, 1, 0], None),
            VideoFormat::Bgra => (4, [2, 1, 0], Some(3)),
            VideoFormat::Rgbx => (4, [0, 1, 2], None),
            VideoFormat::Rgba => (4, [0, 1, 2], Some(3)),
            VideoFormat::Xrgb => (4, [1, 2, 3], None),
            VideoFormat::Argb => (4, [1, 2, 3], Some(0)),
            VideoFormat::Xbgr => (4, [3, 2, 1], None),
            VideoFormat::Abgr => (4, [3, 2, 1], Some(0)),
            VideoFormat::Rgb => (3, [0, 1, 2], None),
            VideoFormat::Bgr => (3, [2, 1, 0], None),
            _ => return None,
        };
        if stride < width * bytes
            || pixels.len() < (height - 1).checked_mul(stride)? + width * bytes
        {
            return None;
        }
        // Some compositors allocate a larger surface and mark the current window
        // extent with crop metadata. Respect it before downsampling the image.
        let crop = buffer.meta::<VideoCropMeta>().map(|meta| meta.rect());
        let (left, top, width, height) = match (crop, alpha) {
            (None, Some(alpha)) => visible_rect(pixels, stride, (width, height), alpha),
            _ => window_rect((width, height), crop)?,
        };
        let longest = width.max(height);
        for limit in [960, 720, 480, 320] {
            let scale = limit.min(longest);
            let w = (width * scale / longest).max(1);
            let h = (height * scale / longest).max(1);
            let mut rgb = Vec::with_capacity(w * h * 3);
            for y in 0..h {
                let row = (top + y * height / h) * stride;
                for x in 0..w {
                    let offset = row + (left + x * width / w) * bytes;
                    rgb.extend([
                        pixels[offset + red],
                        pixels[offset + green],
                        pixels[offset + blue],
                    ]);
                }
            }
            let mut jpeg = Vec::new();
            jpeg_encoder::Encoder::new(&mut jpeg, 72)
                .encode(&rgb, w as u16, h as u16, jpeg_encoder::ColorType::Rgb)
                .ok()?;
            if jpeg.len() <= MAX_JPEG {
                return Some(STANDARD.encode(jpeg));
            }
        }
        None
    }
}

// Some portal backends use a transparent surround on the window surface
// without supplying crop metadata. Use alpha rather than removing black pixels.
fn visible_rect(
    pixels: &[u8],
    stride: usize,
    (width, height): (usize, usize),
    alpha: usize,
) -> (usize, usize, usize, usize) {
    let (mut left, mut top, mut right, mut bottom) = (width, height, 0, 0);
    for y in 0..height {
        let row = &pixels[y * stride..y * stride + width * 4];
        let mut opaque = row.as_chunks::<4>().0.iter().map(|pixel| pixel[alpha] != 0);
        if let Some(first) = opaque.position(|visible| visible) {
            left = left.min(first);
            top = top.min(y);
            right = right.max(
                opaque
                    .rposition(|visible| visible)
                    .map_or(first, |last| first + 1 + last),
            );
            bottom = y;
        }
    }
    if left == width {
        return (0, 0, width, height);
    }
    (left, top, right - left + 1, bottom - top + 1)
}

fn window_rect(
    (frame_width, frame_height): (usize, usize),
    crop: Option<(u32, u32, u32, u32)>,
) -> Option<(usize, usize, usize, usize)> {
    let Some((x, y, width, height)) = crop else {
        return Some((0, 0, frame_width, frame_height));
    };
    let (x, y, width, height) = (x as usize, y as usize, width as usize, height as usize);
    (width > 0
        && height > 0
        && x.checked_add(width)? <= frame_width
        && y.checked_add(height)? <= frame_height)
        .then_some((x, y, width, height))
}

impl Drop for Capture {
    fn drop(&mut self) {
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

#[cfg(test)]
mod tests {
    use super::{visible_rect, window_rect};

    #[tokio::test]
    #[ignore = "requires a real Wayland portal and a user-selected window fixture"]
    async fn native_wayland_share_keeps_named_buttons_unavailable() {
        use crate::computer_use::native;
        use uuid::Uuid;

        assert!(super::is_wayland());
        assert!(native::pick(Uuid::new_v4(), true, None).await.is_err());

        let lease = Uuid::new_v4();
        eprintln!("Select a window in the system picker.");
        assert!(native::pick(lease, false, None).await.unwrap().is_some());
        let scope = native::scope(lease).await;
        let before = native::frame(lease).await;
        let pressed = native::control(lease, Some("Run check")).await;
        let after = native::frame(lease).await;
        native::stop(lease);

        assert_eq!(scope.unwrap().as_deref(), Some("observe"));
        assert!(before.unwrap().is_some());
        assert!(!pressed.unwrap(), "observation cannot activate a button");
        assert!(after.unwrap().is_some(), "the window is still observable");
        assert_eq!(native::scope(lease).await.unwrap(), None);
        assert_eq!(native::frame(lease).await.unwrap(), None);
    }

    #[test]
    fn removes_transparent_padding_but_retains_opaque_black_pixels() {
        let mut pixels = [0; 48];
        pixels[23] = 255;
        pixels[43] = 255;
        assert_eq!(visible_rect(&pixels, 16, (3, 3), 3), (1, 1, 2, 2));
        assert_eq!(visible_rect(&[0; 48], 16, (3, 3), 3), (0, 0, 3, 3));
    }

    #[test]
    fn uses_only_the_valid_compositor_crop() {
        assert_eq!(
            window_rect((1920, 1080), Some((8, 4, 460, 280))),
            Some((8, 4, 460, 280))
        );
        assert_eq!(window_rect((1920, 1080), None), Some((0, 0, 1920, 1080)));
        assert_eq!(window_rect((1920, 1080), Some((1900, 0, 40, 40))), None);
        assert_eq!(window_rect((1920, 1080), Some((0, 0, 0, 40))), None);
    }
}
