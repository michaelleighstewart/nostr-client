import { SimplePool } from "nostr-tools";
import { useNavigate } from "react-router-dom";
import ProfileEditor from "./ProfileEditor";

interface EditProfileProps {
    keyValue: string;
    pool: SimplePool | null;
    nostrExists: boolean | null;
}

const EditProfile: React.FC<EditProfileProps> = (props) => {
    const navigate = useNavigate();
    const showProfile = () => navigate('/profile');
    return (
        <div className="pt-4 pb-20 md:pb-8">
            <ProfileEditor {...props} onSaved={showProfile} onCancel={showProfile} />
        </div>
    );
};

export default EditProfile;
