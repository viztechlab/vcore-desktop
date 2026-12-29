import { Media } from '../rooms/Media';
import '../rooms/rooms.css';

// Team header and Rooms negotiate the same media tracks and controller lane.
export function Voice({ id, member, info }: { id: string; member: string; info: {hostName:string; members:{id:string; name:string}[]} }) {
  return (
    <div className="rs-header-voice">
      <Media
        key={id}
        address={id}
        info={{ me: member, users: {owner:info.hostName, ...Object.fromEntries(info.members.map(m=>[m.id,m.name]))}, online: {}, state: { game: '', ports: {}, muted: {} } }}
        select=""
        cinema={false}
        gaming={false}
        share={() => {}}
      />
    </div>
  );
}
