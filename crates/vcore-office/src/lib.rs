pub mod avatars;
pub mod maintenance;
pub mod rooms;
pub mod sharing;

pub use avatars::{
    create_avatar, delete_avatar, ensure_default_v3_avatars, list_avatars, update_avatar,
    AvatarDto, CreateAvatarReq, UpdateAvatarReq,
};
pub use maintenance::{maintenance_status, run_sweep, MaintenanceStatus};
pub use rooms::{
    create_room, ensure_default_room, get_audio_state, join_room, leave_room, list_members,
    list_positions, list_rooms, update_audio_state, upsert_position, CreateRoomReq,
    ResidentPositionDto, RoomAudioStateDto, RoomDto, RoomMemberDto, UpdateAudioReq,
    UpsertPositionReq, MAX_ROOM_PARTICIPANTS,
};
pub use sharing::{create_share, delete_share, list_shares, CreateShareReq, ShareGrantDto};
