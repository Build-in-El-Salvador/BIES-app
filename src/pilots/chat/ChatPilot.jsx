import ChatView from '../../components/community/ChatView';
import { communityRooms, privateRooms, ownPubkey, connectChat } from './transport';
export default function ChatPilot() {
    return <ChatView {...{ communityRooms, privateRooms, ownPubkey, connectChat }} />;
}
