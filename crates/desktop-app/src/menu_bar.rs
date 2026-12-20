//! The menu bar, as the old Adroit's: the page's actions under the menus
//! they belong to, each shown with the key the page binds it to, and the
//! platform's own items where it has them.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, EventTarget, Manager, State, WebviewWindow, Wry};

use crate::settings_window;

/// An item of the menu bar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Item {
    /// One of the page's actions, run by the page as its key would; the
    /// key shown is the page's, else `fallback` when no key of the page's
    /// is that one.
    Page {
        action: &'static str,
        label: &'static str,
        fallback: Option<&'static str>,
    },
    /// One the app runs itself, with its key unless the page binds it.
    Own {
        id: &'static str,
        label: &'static str,
        key: Option<&'static str>,
    },
    Native(Native),
    Separator,
}

/// The platform's own items.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Native {
    Services,
    Hide,
    HideOthers,
    ShowAll,
    Quit,
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
    Minimize,
    Zoom,
    BringAllToFront,
    Fullscreen,
}

/// What a menu is to the platform besides its items.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Plain,
    /// The menu the platform lists the app's windows in.
    Windows,
    /// The menu the platform puts its help search in.
    Help,
}

pub struct MenuSpec {
    pub title: &'static str,
    pub role: Role,
    pub items: Vec<Item>,
}

pub const NEW_WINDOW: &str = "window.new";
pub const CLOSE_WINDOW: &str = "window.close";
pub const MINIMIZE: &str = "window.minimize";
pub const MAXIMIZE: &str = "window.maximize";
pub const QUIT: &str = "app.quit";

const fn page(action: &'static str, label: &'static str) -> Item {
    Item::Page {
        action,
        label,
        fallback: None,
    }
}

/// The menus, left to right, `mac` telling whether the platform has an app
/// menu and runs its own window items.
pub fn menus(mac: bool) -> Vec<MenuSpec> {
    use Item::{Native as N, Separator as Sep};
    let app = if mac {
        vec![
            page("about.open", "About Adroit"),
            page("settings.open", "Settings…"),
            page("server.restart", "Restart Server…"),
            page("terminal_host.restart", "Restart Terminal Host…"),
            Sep,
            N(Native::Services),
            Sep,
            N(Native::Hide),
            N(Native::HideOthers),
            N(Native::ShowAll),
            Sep,
            N(Native::Quit),
        ]
    } else {
        vec![
            page("about.open", "About Adroit"),
            page("settings.open", "Settings…"),
            page("server.restart", "Restart Server…"),
            page("terminal_host.restart", "Restart Terminal Host…"),
            Sep,
            // GTK draws the platform's own Quit disabled, as it does Minimize.
            Item::Own {
                id: QUIT,
                label: "Quit",
                key: None,
            },
        ]
    };
    let edit = if mac {
        vec![
            N(Native::Undo),
            N(Native::Redo),
            Sep,
            N(Native::Cut),
            N(Native::Copy),
            N(Native::Paste),
            N(Native::SelectAll),
        ]
    } else {
        // Beside macOS the menu's Undo and Redo take Ctrl+Z and Ctrl+Y from
        // the page, where Neovim and the text fields undo for themselves.
        vec![
            N(Native::Cut),
            N(Native::Copy),
            N(Native::Paste),
            N(Native::SelectAll),
        ]
    };
    // GTK cannot run the platform's own Minimize and Maximize, and draws them
    // disabled; the app runs its own in their places.
    let window = if mac {
        vec![
            N(Native::Minimize),
            N(Native::Zoom),
            Sep,
            N(Native::BringAllToFront),
        ]
    } else {
        vec![
            Item::Own {
                id: MINIMIZE,
                label: "Minimize",
                key: None,
            },
            Item::Own {
                id: MAXIMIZE,
                label: "Maximize",
                key: None,
            },
        ]
    };
    vec![
        MenuSpec {
            title: "adroit-next",
            role: Role::Plain,
            items: app,
        },
        MenuSpec {
            title: "Session",
            role: Role::Plain,
            items: vec![
                page("session.new", "New Session"),
                page("session.new_tab", "New Session in New Tab"),
                page("session.scratch", "New Scratch Session"),
                page("session.scratch_tab", "New Scratch Session in New Tab"),
                page("picker.open", "Go to or Start Session…"),
                Sep,
                page("terminal.new", "New Terminal"),
                page("terminal.new_tab", "New Terminal in New Tab"),
                Sep,
                page("tab.close", "Close Tab"),
                Item::Own {
                    id: NEW_WINDOW,
                    label: "New Window",
                    key: mac.then_some("Cmd+Alt+N"),
                },
                Item::Own {
                    id: CLOSE_WINDOW,
                    label: "Close Window",
                    key: mac.then_some("Cmd+Shift+W"),
                },
                Sep,
                page("session.rename", "Rename…"),
                page("program.stop", "Stop"),
            ],
        },
        MenuSpec {
            title: "Edit",
            role: Role::Plain,
            items: edit,
        },
        MenuSpec {
            title: "View",
            role: Role::Plain,
            items: vec![
                page("tree.toggle", "Toggle Tree"),
                page("details.toggle", "Toggle Details"),
                Sep,
                page("tree.filter", "Filter…"),
                Sep,
                Item::Page {
                    action: "zoom.in",
                    label: "Zoom In",
                    fallback: mac.then_some("Cmd+="),
                },
                Item::Page {
                    action: "zoom.out",
                    label: "Zoom Out",
                    fallback: mac.then_some("Cmd+-"),
                },
                Item::Page {
                    action: "zoom.reset",
                    label: "Actual Size",
                    fallback: mac.then_some("Cmd+0"),
                },
                Sep,
                N(Native::Fullscreen),
            ],
        },
        MenuSpec {
            title: "Go",
            role: Role::Plain,
            items: vec![
                page("tab.next", "Next Tab"),
                page("tab.prev", "Previous Tab"),
                page("tab.recent", "Recent Tab"),
                Sep,
                page("session.next_waiting", "Next That Needs You"),
                page("session.prev_waiting", "Previous That Needs You"),
                Sep,
                page("pane.left", "Left Pane"),
                page("pane.down", "Pane Below"),
                page("pane.up", "Pane Above"),
                page("pane.right", "Right Pane"),
                page("pane.next", "Next Pane"),
                page("pane.prev", "Previous Pane"),
                page("pane.first", "First Pane"),
                page("pane.last", "Last Pane"),
                page("prompt.write", "Prompt"),
            ],
        },
        MenuSpec {
            title: "Layout",
            role: Role::Plain,
            items: vec![
                page("pane.split_right", "Split Side by Side"),
                page("pane.split_down", "Split One Above the Other"),
                page("pane.close", "Close Pane"),
                page("pane.close_others", "Close Other Panes"),
                Sep,
                page("pane.move_left", "Move Pane to the Left"),
                page("pane.move_down", "Move Pane to the Bottom"),
                page("pane.move_up", "Move Pane to the Top"),
                page("pane.move_right", "Move Pane to the Right"),
                page("pane.exchange", "Exchange"),
                page("pane.rotate", "Rotate"),
                page("tab.move_prev", "Move Tab Left"),
                page("tab.move_next", "Move Tab Right"),
                Sep,
                page("pane.equalize", "Equal Sizes"),
                page("pane.wider", "Wider"),
                page("pane.narrower", "Narrower"),
                page("pane.taller", "Taller"),
                page("pane.shorter", "Shorter"),
            ],
        },
        MenuSpec {
            title: "Window",
            role: Role::Windows,
            items: window,
        },
        MenuSpec {
            title: "Help",
            role: Role::Help,
            items: vec![page("keys.open", "Keyboard Shortcuts")],
        },
    ]
}

/// The key `item` shows, given the keys the page binds its actions to: an
/// item of the app's own, or a fallback, gives way to a key of the page's,
/// so the menu never takes a key the page binds to something else.
pub fn key_of(item: &Item, page_keys: &HashMap<String, String>) -> Option<String> {
    let taken = |key: &str| {
        page_keys
            .values()
            .any(|bound| bound.eq_ignore_ascii_case(key))
    };
    match item {
        Item::Page {
            action, fallback, ..
        } => page_keys
            .get(*action)
            .cloned()
            .or_else(|| fallback.filter(|key| !taken(key)).map(String::from)),
        Item::Own { key, .. } => key.filter(|key| !taken(key)).map(String::from),
        Item::Native(_) | Item::Separator => None,
    }
}

/// The keys the page last said it binds, by action, and whether a key is
/// being recorded, when the menu takes none.
#[derive(Default)]
pub struct PageKeys(Mutex<(HashMap<String, String>, bool)>);

/// Whether `item` is in the menu, with the key it shows: while keys are
/// recorded the menu leaves out the platform's items, whose keys it cannot
/// take away, and shows its own without theirs.
fn shown(
    item: &Item,
    page_keys: &HashMap<String, String>,
    recording: bool,
) -> Option<Option<String>> {
    match item {
        Item::Native(_) if recording => None,
        _ if recording => Some(None),
        _ => Some(key_of(item, page_keys)),
    }
}

/// Builds the menu bar, the page's items showing `page_keys`.
pub fn build(
    app: &AppHandle,
    page_keys: &HashMap<String, String>,
    recording: bool,
) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    for spec in menus(cfg!(target_os = "macos")) {
        let submenu = Submenu::new(app, spec.title, true)?;
        for item in &spec.items {
            if let Some(key) = shown(item, page_keys, recording) {
                submenu.append(made(app, item, key)?.as_ref())?;
            }
        }
        menu.append(&submenu)?;
        match spec.role {
            #[cfg(target_os = "macos")]
            Role::Windows => submenu.set_as_windows_menu_for_nsapp()?,
            #[cfg(target_os = "macos")]
            Role::Help => submenu.set_as_help_menu_for_nsapp()?,
            _ => {}
        }
    }
    Ok(menu)
}

fn made(
    app: &AppHandle,
    item: &Item,
    key: Option<String>,
) -> tauri::Result<Box<dyn IsMenuItem<Wry>>> {
    Ok(match *item {
        Item::Page { action, label, .. } => {
            Box::new(MenuItem::with_id(app, action, label, true, key.as_deref())?)
        }
        Item::Own { id, label, .. } => {
            Box::new(MenuItem::with_id(app, id, label, true, key.as_deref())?)
        }
        Item::Separator => Box::new(PredefinedMenuItem::separator(app)?),
        Item::Native(native) => Box::new(match native {
            Native::Services => PredefinedMenuItem::services(app, None)?,
            Native::Hide => PredefinedMenuItem::hide(app, None)?,
            Native::HideOthers => PredefinedMenuItem::hide_others(app, None)?,
            Native::ShowAll => PredefinedMenuItem::show_all(app, None)?,
            Native::Quit => PredefinedMenuItem::quit(app, None)?,
            Native::Undo => PredefinedMenuItem::undo(app, None)?,
            Native::Redo => PredefinedMenuItem::redo(app, None)?,
            Native::Cut => PredefinedMenuItem::cut(app, None)?,
            Native::Copy => PredefinedMenuItem::copy(app, None)?,
            Native::Paste => PredefinedMenuItem::paste(app, None)?,
            Native::SelectAll => PredefinedMenuItem::select_all(app, None)?,
            Native::Minimize => PredefinedMenuItem::minimize(app, None)?,
            Native::Zoom => PredefinedMenuItem::maximize(app, Some("Zoom"))?,
            Native::BringAllToFront => PredefinedMenuItem::bring_all_to_front(app, None)?,
            Native::Fullscreen => PredefinedMenuItem::fullscreen(app, None)?,
        }),
    })
}

/// Shows the keys the page binds its actions to beside their items.
#[tauri::command]
pub fn menu_keys(
    app: AppHandle,
    kept: State<'_, PageKeys>,
    keys: HashMap<String, String>,
) -> Result<(), String> {
    let mut kept = kept.0.lock().map_err(|e| e.to_string())?;
    if kept.0 == keys {
        return Ok(());
    }
    kept.0 = keys;
    let menu = build(&app, &kept.0, kept.1).map_err(|e| e.to_string())?;
    app.set_menu(menu).map(drop).map_err(|e| e.to_string())
}

/// Takes the keys from the menu while the page records one, so the keys
/// pressed reach the recording, and gives them back after.
#[tauri::command]
pub fn menu_recording(app: AppHandle, recording: bool) -> Result<(), String> {
    set_recording(&app, recording)
}

/// Whether a key is being recorded, the menu taking none while one is.
pub fn set_recording(app: &AppHandle, recording: bool) -> Result<(), String> {
    let kept = app.state::<PageKeys>();
    let mut kept = kept.0.lock().map_err(|e| e.to_string())?;
    if kept.1 == recording {
        return Ok(());
    }
    kept.1 = recording;
    let menu = build(app, &kept.0, kept.1).map_err(|e| e.to_string())?;
    app.set_menu(menu).map(drop).map_err(|e| e.to_string())
}

/// The window on the machine's work last in front, which the page's items
/// act in while the settings window is.
#[derive(Default)]
pub struct LastFront(Mutex<Option<String>>);

impl LastFront {
    pub fn came(&self, label: &str) {
        if label == settings_window::LABEL {
            return;
        }
        if let Ok(mut last) = self.0.lock() {
            *last = Some(label.to_string());
        }
    }
}

/// Runs the item `id` chosen: the page's action in the window it acts in,
/// or the app's own.
pub fn chosen(app: &AppHandle, id: &str) -> tauri::Result<()> {
    let front = app
        .webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false));
    match id {
        NEW_WINDOW => crate::new_window(app),
        CLOSE_WINDOW => front.map_or(Ok(()), |window| window.close()),
        MINIMIZE => front.map_or(Ok(()), |window| window.minimize()),
        QUIT => {
            app.exit(0);
            Ok(())
        }
        MAXIMIZE => match front {
            Some(window) if window.is_maximized()? => window.unmaximize(),
            Some(window) => window.maximize(),
            None => Ok(()),
        },
        action => {
            let Some(target) = acting(app, front, action) else {
                return Ok(());
            };
            app.emit_to(
                EventTarget::webview_window(target.label()),
                "menu",
                action.to_string(),
            )
        }
    }
}

/// The window `action` acts in: the one in front, or, while the settings
/// window is, the settings window for what it does itself and the window
/// on the work last in front for the rest.
fn acting(app: &AppHandle, front: Option<WebviewWindow>, action: &str) -> Option<WebviewWindow> {
    match front {
        Some(window) if window.label() != settings_window::LABEL => Some(window),
        Some(window) if settings_acts(action) => Some(window),
        _ => work_window(app),
    }
}

/// The window on the machine's work last in front, else any such window.
pub fn work_window(app: &AppHandle) -> Option<WebviewWindow> {
    let last = || {
        let label = app.state::<LastFront>().0.lock().ok()?.clone()?;
        app.get_webview_window(&label)
    };
    last().or_else(|| {
        app.webview_windows()
            .into_values()
            .find(|window| window.label() != settings_window::LABEL)
    })
}

/// Whether the settings window does `action` itself rather than pass it on.
fn settings_acts(action: &str) -> bool {
    matches!(
        action,
        "settings.open"
            | "about.open"
            | "tab.close"
            | "keys.open"
            | "zoom.in"
            | "zoom.out"
            | "zoom.reset"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(action, key)| (action.to_string(), key.to_string()))
            .collect()
    }

    fn find(mac: bool, wanted: &str) -> Item {
        menus(mac)
            .into_iter()
            .flat_map(|menu| menu.items)
            .find(|item| match item {
                Item::Page { action, .. } => *action == wanted,
                Item::Own { id, .. } => *id == wanted,
                _ => false,
            })
            .unwrap_or_else(|| panic!("no item {wanted}"))
    }

    #[test]
    fn the_menus_are_the_old_adroit_s_in_its_order() {
        let titles: Vec<_> = menus(true).iter().map(|menu| menu.title).collect();
        assert_eq!(
            titles,
            [
                "adroit-next",
                "Session",
                "Edit",
                "View",
                "Go",
                "Layout",
                "Window",
                "Help"
            ]
        );
    }

    #[test]
    fn the_app_menu_starts_with_the_page_s_about_and_settings() {
        for mac in [true, false] {
            let app = &menus(mac)[0].items;
            assert_eq!(
                app[..2],
                [
                    page("about.open", "About Adroit"),
                    page("settings.open", "Settings…"),
                ]
            );
        }
    }

    #[test]
    fn the_restarts_follow_settings_in_the_app_menu_as_the_old_adroit_s_did() {
        for mac in [true, false] {
            let app = &menus(mac)[0].items;
            let settings = app
                .iter()
                .position(|item| *item == page("settings.open", "Settings…"))
                .unwrap();
            assert_eq!(
                app[settings + 1..settings + 3],
                [
                    page("server.restart", "Restart Server…"),
                    page("terminal_host.restart", "Restart Terminal Host…"),
                ]
            );
        }
    }

    #[test]
    fn a_page_item_shows_the_key_the_page_binds_it_to() {
        let page_keys = keys(&[("settings.open", "Cmd+,"), ("tab.close", "Cmd+W")]);
        assert_eq!(
            key_of(&find(true, "settings.open"), &page_keys).as_deref(),
            Some("Cmd+,")
        );
        assert_eq!(
            key_of(&find(true, "tab.close"), &page_keys).as_deref(),
            Some("Cmd+W")
        );
        assert_eq!(key_of(&find(true, "tree.filter"), &page_keys), None);
    }

    #[test]
    fn while_keys_are_recorded_no_item_takes_a_key() {
        let page_keys = keys(&[("settings.open", "Cmd+,"), ("tab.close", "Cmd+W")]);
        for mac in [true, false] {
            for spec in menus(mac) {
                for item in &spec.items {
                    assert!(
                        matches!(shown(item, &page_keys, true), None | Some(None)),
                        "{item:?} takes a key while keys are recorded"
                    );
                }
            }
        }
        assert_eq!(
            shown(&find(true, "tab.close"), &page_keys, false),
            Some(Some("Cmd+W".to_string()))
        );
    }

    #[test]
    fn closing_the_window_leaves_command_w_to_the_page_s_tab() {
        let page_keys = keys(&[("tab.close", "Cmd+W")]);
        assert_eq!(
            key_of(&find(true, CLOSE_WINDOW), &page_keys).as_deref(),
            Some("Cmd+Shift+W")
        );
        assert_eq!(
            key_of(&find(true, NEW_WINDOW), &page_keys).as_deref(),
            Some("Cmd+Alt+N")
        );
    }

    #[test]
    fn a_new_window_leaves_the_keys_of_a_new_session_to_the_page() {
        let page_keys = keys(&[("session.new", "Cmd+N"), ("session.new_tab", "Cmd+Shift+N")]);
        assert_eq!(
            key_of(&find(true, "session.new"), &page_keys).as_deref(),
            Some("Cmd+N")
        );
        assert_eq!(
            key_of(&find(true, NEW_WINDOW), &page_keys).as_deref(),
            Some("Cmd+Alt+N")
        );
        assert_eq!(key_of(&find(false, NEW_WINDOW), &HashMap::new()), None);
    }

    #[test]
    fn an_item_of_the_app_s_own_gives_way_to_a_key_the_page_binds() {
        let page_keys = keys(&[("tree.toggle", "Cmd+Alt+N"), ("tree.filter", "cmd+=")]);
        assert_eq!(key_of(&find(true, NEW_WINDOW), &page_keys), None);
        assert_eq!(key_of(&find(true, "zoom.in"), &page_keys), None);
        assert_eq!(
            key_of(&find(true, "zoom.out"), &page_keys).as_deref(),
            Some("Cmd+-")
        );
    }

    #[test]
    fn beside_macos_the_app_runs_its_own_window_items_and_leaves_undo_to_the_page() {
        let all: Vec<Item> = menus(false)
            .into_iter()
            .flat_map(|menu| menu.items)
            .collect();
        assert!(all.contains(&find(false, MINIMIZE)));
        assert!(all.contains(&find(false, MAXIMIZE)));
        assert!(all.contains(&find(false, QUIT)));
        assert!(!all.contains(&Item::Native(Native::Quit)));
        assert!(!all.contains(&Item::Native(Native::Undo)));
        assert!(!all.contains(&Item::Native(Native::Services)));
        assert_eq!(key_of(&find(false, "zoom.in"), &HashMap::new()), None);
    }

    #[test]
    fn the_settings_window_does_only_what_it_has_itself() {
        assert!(settings_acts("tab.close"));
        assert!(settings_acts("keys.open"));
        assert!(settings_acts("about.open"));
        assert!(!settings_acts("tree.toggle"));
        assert!(!settings_acts("session.new"));
    }
}
