// Older clients include a local display choice. The community bridge ignores
// it. Other consumers of protocol.rs may supply a narrower wire type.
pub type Companion = String;

mod protocol;
pub use protocol::*;
