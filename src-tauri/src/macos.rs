use std::{
    cell::{Cell, RefCell},
    ptr::NonNull,
};

use block2::RcBlock;
use objc2::{rc::Retained, runtime::ProtocolObject};
use objc2_app_kit::{
    NSView, NSViewFrameDidChangeNotification, NSWindow, NSWindowButton,
    NSWindowDidUpdateNotification,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSObjectProtocol};
use tauri::WebviewWindow;

const TRAFFIC_LIGHT_X: f64 = 14.0;
const TRAFFIC_LIGHT_Y: f64 = 22.0;

type Observer = Retained<ProtocolObject<dyn NSObjectProtocol>>;

thread_local! {
    static APPLYING_INSET: Cell<bool> = const { Cell::new(false) };
    static BUTTON_LAYOUT: Cell<Option<(f64, f64)>> = const { Cell::new(None) };
    static OBSERVERS: RefCell<Vec<Observer>> = const { RefCell::new(Vec::new()) };
}

struct InsetGuard;

impl Drop for InsetGuard {
    fn drop(&mut self) {
        APPLYING_INSET.with(|applying| applying.set(false));
    }
}

fn native_window(window: &WebviewWindow) -> Result<&NSWindow, String> {
    let ptr = window.ns_window().map_err(|e| e.to_string())?;
    if ptr.is_null() {
        return Err("missing native window".to_string());
    }
    // SAFETY: Tauri owns the NSWindow for the lifetime of `window`; all callers
    // run on the main thread.
    Ok(unsafe { &*ptr.cast::<NSWindow>() })
}

fn apply_traffic_light_inset(window: &NSWindow) {
    if APPLYING_INSET.with(|applying| applying.replace(true)) {
        return;
    }
    let _guard = InsetGuard;

    let Some(close) = window.standardWindowButton(NSWindowButton::CloseButton) else {
        return;
    };
    let Some(miniaturize) = window.standardWindowButton(NSWindowButton::MiniaturizeButton) else {
        return;
    };
    // SAFETY: AppKit's standard window buttons have the titlebar container as
    // their second superview.
    let Some(title_bar_container) = (unsafe { close.superview().and_then(|v| v.superview()) })
    else {
        return;
    };

    let close_rect = close.frame();
    let title_bar_height = close_rect.size.height + TRAFFIC_LIGHT_Y;
    let mut title_bar_rect = title_bar_container.frame();
    title_bar_rect.size.height = title_bar_height;
    title_bar_rect.origin.y = window.frame().size.height - title_bar_height;
    if title_bar_rect != title_bar_container.frame() {
        title_bar_container.setFrame(title_bar_rect);
    }

    let (spacing, button_y) = BUTTON_LAYOUT.with(Cell::get).unwrap_or((
        miniaturize.frame().origin.x - close_rect.origin.x,
        close_rect.origin.y,
    ));
    let mut buttons = vec![close, miniaturize];
    if let Some(zoom) = window.standardWindowButton(NSWindowButton::ZoomButton) {
        buttons.push(zoom);
    }
    for (index, button) in buttons.into_iter().enumerate() {
        let mut rect = button.frame();
        rect.origin.x = TRAFFIC_LIGHT_X + index as f64 * spacing;
        rect.origin.y = button_y;
        if rect.origin != button.frame().origin {
            button.setFrameOrigin(rect.origin);
        }
    }
}

pub(crate) fn reassert_traffic_lights(window: &WebviewWindow) {
    if let Ok(window) = native_window(window) {
        apply_traffic_light_inset(window);
    }
}

pub(crate) fn install_traffic_light_guard(window: &WebviewWindow) -> Result<(), String> {
    let window = native_window(window)?;
    let Some(close) = window.standardWindowButton(NSWindowButton::CloseButton) else {
        return Ok(());
    };
    let Some(miniaturize) = window.standardWindowButton(NSWindowButton::MiniaturizeButton) else {
        return Ok(());
    };
    // SAFETY: Same AppKit titlebar hierarchy assumption as above.
    let Some(title_bar_container) = (unsafe { close.superview().and_then(|v| v.superview()) })
    else {
        return Ok(());
    };

    BUTTON_LAYOUT.with(|layout| {
        layout.set(Some((
            miniaturize.frame().origin.x - close.frame().origin.x,
            close.frame().origin.y,
        )));
    });
    apply_traffic_light_inset(window);

    // Wry reapplies its inset from drawRect:, but AppKit can reset it during a
    // later layout pass without drawing. Observe the layout itself instead.
    let block = RcBlock::new(|notification: NonNull<NSNotification>| {
        // SAFETY: NSNotificationCenter supplies a valid notification for the
        // duration of the block call.
        let notification = unsafe { notification.as_ref() };
        let Some(object) = notification.object() else {
            return;
        };
        let Ok(view) = object.downcast::<NSView>() else {
            return;
        };
        if let Some(window) = view.window() {
            apply_traffic_light_inset(&window);
        }
    });

    let center = NSNotificationCenter::defaultCenter();
    let zoom = window.standardWindowButton(NSWindowButton::ZoomButton);
    let mut views: Vec<&NSView> = vec![&title_bar_container, &close, &miniaturize];
    if let Some(zoom) = &zoom {
        views.push(zoom);
    }
    for view in views {
        view.setPostsFrameChangedNotifications(true);
        // SAFETY: The block accepts the notification's declared type and the
        // observer token is retained on this main thread for the app's life.
        let observer = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(NSViewFrameDidChangeNotification),
                Some(view.as_ref()),
                None,
                &block,
            )
        };
        OBSERVERS.with(|observers| observers.borrow_mut().push(observer));
    }

    let window_block = RcBlock::new(|notification: NonNull<NSNotification>| {
        // SAFETY: NSNotificationCenter supplies a valid notification for the
        // duration of the block call.
        let notification = unsafe { notification.as_ref() };
        let Some(object) = notification.object() else {
            return;
        };
        if let Ok(window) = object.downcast::<NSWindow>() {
            apply_traffic_light_inset(&window);
        }
    });
    // SAFETY: The window outlives its app-lifetime observer; updates are
    // delivered on the main thread.
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWindowDidUpdateNotification),
            Some(window.as_ref()),
            None,
            &window_block,
        )
    };
    OBSERVERS.with(|observers| observers.borrow_mut().push(observer));
    Ok(())
}
