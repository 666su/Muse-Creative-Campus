import { MEETING_ROOMS } from '../../../src/office-meetings.js';

/**
 * Public per-room occupancy projection. It exposes only room identity and
 * active-meeting counts so unauthenticated visitors can see whether a shared
 * room is occupied without learning the meeting title, agenda, participants,
 * turns or minutes. Those remain behind the existing Worker Token endpoints.
 */
export function publicMeetingRooms(db) {
  let rows = [];
  let failed = false;
  try {
    rows = db.prepare(`SELECT room_id, COUNT(*) AS active_count
      FROM office_meetings
      WHERE state = 'active' AND room_id IS NOT NULL
      GROUP BY room_id`).all();
  } catch {
    failed = true;
    rows = [];
  }
  if (failed) {
    return MEETING_ROOMS.map((room) => ({
      id: room.id,
      name: room.name,
      occupied: null,
      activeMeetingCount: null,
      state: 'unknown',
    }));
  }
  const counts = new Map();
  for (const row of rows) {
    if (typeof row?.room_id === 'string') counts.set(row.room_id, Number(row.active_count) || 0);
  }
  return MEETING_ROOMS.map((room) => {
    const activeMeetingCount = counts.get(room.id) || 0;
    return {
      id: room.id,
      name: room.name,
      occupied: activeMeetingCount > 0,
      activeMeetingCount,
      state: activeMeetingCount > 0 ? 'occupied' : 'available',
    };
  });
}
