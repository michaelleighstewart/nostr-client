
import { fetchLatest, publishEvent, signEvent, useRelaysReady } from '../utils/relayPool';
import { SimplePool } from "nostr-tools";
import { UploadError, uploadFile } from "../utils/helperFunctions";
import { useState, useEffect, useRef } from "react";
import Loading from "./Loading";
import { showCustomToast } from "./CustomToast";
import { queueBatchJob } from "../utils/apiConstants";
import { getUserPublicKey } from "../utils/profileUtils";
import { setMetadataToCache } from "../utils/cachingUtils";

interface EditProfileProps {
    keyValue: string;
    pool: SimplePool | null;
    nostrExists: boolean | null;
}

const EditProfile : React.FC<EditProfileProps> = (props: EditProfileProps) => {
    const [name, setName] = useState<string|undefined>('');
    const [about, setAbout] = useState<string|undefined>('');
    const [picture, setPicture] = useState<string|undefined>('');
    const [lightningAddress, setLightningAddress] = useState<string|undefined>('');
    const [existingProfile, setExistingProfile] = useState<Record<string, unknown> | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [uploadingPicture, setUploadingPicture] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const isPoolReady = useRelaysReady(props.pool);


    useEffect(() => {
        if (!isPoolReady) return;
        setLoading(true);
        const fetchData = async() => {
            try {
                const pk = await getUserPublicKey(props.nostrExists ?? false, props.keyValue);
                const latest = await fetchLatest(props.pool!, { kinds: [0], authors: [pk] });
                const metadata = latest ? JSON.parse(latest.content) : {};
                setExistingProfile(metadata);
                setName(metadata.name || '');
                setAbout(metadata.about || '');
                setPicture(metadata.picture || '');
                setLightningAddress(metadata.lud16 || metadata.nip05 || '');
            } catch (error) {
                console.error("Error loading profile:", error);
                showCustomToast("Couldn't load your profile. Please refresh and try again.", "error");
            } finally {
                setLoading(false);
            }
        }
        fetchData();
      }, [props.nostrExists, isPoolReady, props.keyValue, props.pool]);

    const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) {
            console.error('No file selected');
            return;
        }
    
        setUploadingPicture(true);
        try {
            setPicture(await uploadFile(file, props.nostrExists, props.keyValue));
        } catch (error) {
            console.error('Error uploading picture:', error);
            showCustomToast(error instanceof UploadError ? error.message : "Failed to upload picture. Please try again.", "error");
        } finally {
            setUploadingPicture(false);
        }
    };

    async function saveProfile() {
        setSaving(true);
        if (!props.pool) {
            showCustomToast("Pool is not initialized", "error");
            setSaving(false);
            return;
        }
        if (!existingProfile) {
            // Saving now would replace the profile with only what's on this form
            showCustomToast("Your profile hasn't loaded yet. Please refresh and try again.", "error");
            setSaving(false);
            return;
        }
        // A profile is replaced whole, so carry over the fields this form doesn't show
        const profile = {
            ...existingProfile,
            name: name,
            about: about,
            picture: picture,
            lud16: lightningAddress
        }
        try {
            const signedEvent = await signEvent({
                kind: 0,
                created_at: Math.floor(Date.now() / 1000),
                tags: [],
                content: JSON.stringify(profile),
            }, props.nostrExists, props.keyValue);
            await publishEvent(props.pool, signedEvent);
            setExistingProfile(profile);
            setMetadataToCache(signedEvent.pubkey, profile);
            queueBatchJob('user_metadata_processor', { pubkeys: [signedEvent.pubkey] });

            showCustomToast("Profile updated successfully!");
        } catch (error) {
            console.error("Error saving profile:", error);
            showCustomToast("Failed to update profile. Please try again.", "error");
        } finally {
            setSaving(false);
        }
    }

    if (loading || saving) return <div className="h-screen"><Loading vCentered={false}></Loading></div>

    return (
        <div className="pt-4 pb-20 md:pb-8">
            <div className="card p-6">
                <div className="pb-6">
                    <label htmlFor="name" 
                        className="block mb-2 text-sm font-medium text-white">Name: </label>
                    <input type="text" id="name" 
                        className="input-field" 
                        placeholder={"John Smith"}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        />
                </div>
                <div className="pb-6">
                    <label htmlFor="about" 
                        className="block mb-2 text-sm font-medium text-white">About: </label>
                    <input type="text" id="about" 
                        className="input-field" 
                        placeholder={"Something about you..."}
                        value={about}
                        onChange={(e) => setAbout(e.target.value)}
                        />
                </div>
                <div className="pb-6">
                    <label htmlFor="picture" 
                        className="block mb-2 text-sm font-medium text-white">Picture: </label>
                    <input 
                        type="file" 
                        id="picture" 
                        accept="image/*"
                        className="hidden"
                        ref={fileInputRef}
                        onChange={handleFileUpload}
                    />
                    <button 
                        onClick={() => fileInputRef.current?.click()}
                        className="btn-secondary"
                        disabled={uploadingPicture}
                    >
                        {uploadingPicture ? 'Uploading...' : 'Choose File'}
                    </button>
                    {uploadingPicture && <div className="h-screen"><Loading vCentered={false} /></div>}
                    {picture && !uploadingPicture && (
                        <img src={picture} alt="Profile" className="mt-2 w-[80px] h-[80px] object-cover rounded-full" />
                    )}
                </div>
                <div className="pb-6">
                    <label htmlFor="lightning-address"
                        className="block mb-2 text-sm font-medium text-white">Lightning Wallet Address: </label>
                    <input type="text" id="lightning-address"
                        className="input-field" 
                        placeholder={"Lightning Wallet Address - eg. john@getalby.com"}
                        value={lightningAddress}
                        onChange={(e) => setLightningAddress(e.target.value)}
                        /> 
                </div>
                <div className="pt-4 flex justify-end">
                    <button 
                        className={`btn-primary ${saving ? 'opacity-50 cursor-not-allowed' : ''}`}
                        onClick={saveProfile}
                        disabled={saving}
                    >
                        Save
                    </button>
                </div>
            </div>
        </div>
    );
  }
  
  export default EditProfile;