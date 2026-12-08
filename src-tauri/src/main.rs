// Em release, sem a janela de console do Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    grao_lib::run();
}
