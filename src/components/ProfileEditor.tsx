import { useState, useEffect, useRef } from "react";
import { SimplePool } from "nostr-tools";
import { publishEvent, signEvent } from '../utils/relayPool';
import { UploadError, uploadFile } from "../utils/helperFunctions";
import { getUserPublicKey } from "../utils/profileUtils";
import { normalizeMetadata, setMetadataToCache } from "../utils/cachingUtils";
import { lookUpProfile, parseProfile, relayNames } from "../utils/profileLoader";
import { RELAYS } from "../utils/constants";
import { Metadata } from "../utils/interfaces";
import Loading from "./Loading";
import { showCustomToast } from "./CustomToast";

interface ProfileEditorProps {
    keyValue: string;
    pool: SimplePool | null;
    nostrExists: boolean | null;
    onSaved: (metadata: Metadata) => void;
    onCancel: () => void;
}

const EMPTY_FORM = { name: '', about: '', picture: '', lud16: '' };
type Form = typeof EMPTY_FORM;
const FIELDS = Object.keys(EMPTY_FORM) as (keyof Form)[];

const asText = (value: unknown) => typeof value === 'string' ? value : '';

const ProfileEditor: React.FC<ProfileEditorProps> = ({ keyValue, pool, nostrExists, onSaved, onCancel }) => {
    const [form, setForm] = useState<Form>(EMPTY_FORM);
    const [initial, setInitial] = useState<Form>(EMPTY_FORM);
    const [pubkey, setPubkey] = useState('');
    const [nip05, setNip05] = useState('');
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [attempt, setAttempt] = useState(0);
    const [saving, setSaving] = useState(false);
    const [uploadingPicture, setUploadingPicture] = useState(false);
    // Relays that might hold a profile this save would replace
    const [unconfirmedRelays, setUnconfirmedRelays] = useState<string[]>([]);
    const fileInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!pool) return;
        let cancelled = false;
        const load = async () => {
            setLoading(true);
            setLoadError('');
            const pk = await getUserPublicKey(nostrExists ?? false, keyValue).catch(() => null);
            if (cancelled) return;
            if (!pk) {
                setLoadError("Couldn't read your key. If you use a Nostr extension, unlock it and approve the request.");
                setLoading(false);
                return;
            }
            const { event, unreachable } = await lookUpProfile(pool, pk);
            if (cancelled) return;
            if (!event && unreachable.length === RELAYS.length) {
                setLoadError("Couldn't reach any relays to load your profile.");
                setLoading(false);
                return;
            }
            const profile = parseProfile(event);
            const loaded = {
                name: asText(profile.name),
                about: asText(profile.about),
                picture: asText(profile.picture),
                lud16: asText(profile.lud16),
            };
            setPubkey(pk);
            setNip05(asText(profile.nip05));
            setInitial(loaded);
            setForm(loaded);
            setUnconfirmedRelays([]);
            setLoading(false);
        };
        load();
        return () => { cancelled = true; };
    }, [pool, nostrExists, keyValue, attempt]);

    const setField = (field: keyof Form, value: string) => setForm(prev => ({ ...prev, [field]: value }));
    const changedFields = FIELDS.filter(field => form[field] !== initial[field]);

    const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        setUploadingPicture(true);
        try {
            setField('picture', await uploadFile(file, nostrExists, keyValue));
        } catch (error) {
            console.error('Error uploading picture:', error);
            showCustomToast(error instanceof UploadError ? error.message : "Failed to upload picture. Please try again.", "error");
        } finally {
            setUploadingPicture(false);
        }
    };

    const saveProfile = async (replaceUnseen: boolean) => {
        if (!pool) return;
        setSaving(true);
        try {
            // Look again: another app may have changed the profile since this form opened
            const { event: latest, unreachable } = await lookUpProfile(pool, pubkey);
            if (!latest && unreachable.length === RELAYS.length) {
                showCustomToast("Couldn't reach any relays. Your changes are still here, so please try again.", "error");
                return;
            }
            if (!latest && unreachable.length > 0 && !replaceUnseen) {
                setUnconfirmedRelays(unreachable);
                return;
            }
            // A profile is replaced whole, so carry over everything the user didn't change
            const profile = { ...parseProfile(latest) };
            changedFields.forEach(field => { profile[field] = form[field].trim(); });

            const signedEvent = await signEvent({
                kind: 0,
                // Relays keep the newest, so never sign one older than the profile it replaces
                created_at: Math.max(Math.floor(Date.now() / 1000), (latest?.created_at ?? 0) + 1),
                tags: latest?.tags ?? [],
                content: JSON.stringify(profile),
            }, nostrExists, keyValue);
            if (signedEvent.pubkey !== pubkey) {
                showCustomToast("Your extension switched accounts, so nothing was saved. Please reload the page.", "error");
                return;
            }
            await publishEvent(pool, signedEvent);
            setMetadataToCache(pubkey, profile);
            showCustomToast("Profile updated successfully!");
            onSaved(normalizeMetadata(profile));
        } catch (error) {
            console.error("Error saving profile:", error);
            showCustomToast("Failed to update profile. Please try again.", "error");
        } finally {
            setSaving(false);
        }
    };

    if (loading) return <div className="card p-6 mb-6"><Loading vCentered={false} /></div>;

    if (loadError) {
        return (
            <div className="card p-8 mb-6 text-center" role="alert">
                <p className="text-sm text-gray-400 mb-4">{loadError}</p>
                <div className="flex justify-center gap-2">
                    <button className="btn-secondary text-sm" onClick={onCancel}>Cancel</button>
                    <button className="btn-primary text-sm" onClick={() => setAttempt(n => n + 1)}>Try again</button>
                </div>
            </div>
        );
    }

    const labelClass = "block mb-2 text-sm font-medium text-white";
    const busy = saving || uploadingPicture;

    return (
        <form className="card p-6 mb-6" onSubmit={e => { e.preventDefault(); saveProfile(false); }}>
            <h1 className="text-lg font-semibold text-white mb-6">Edit profile</h1>
            <fieldset disabled={busy}>
                <div className="pb-6 flex items-center gap-4">
                    {form.picture
                        ? <img src={form.picture} alt="Your profile picture" className="w-20 h-20 object-cover rounded-full" />
                        : <div className="w-20 h-20 rounded-full bg-gray-700" />}
                    <input type="file" accept="image/*" className="hidden" ref={fileInputRef}
                        aria-label="Profile picture" onChange={handleFileUpload} />
                    <button type="button" onClick={() => fileInputRef.current?.click()} className="btn-secondary text-sm">
                        {uploadingPicture ? 'Uploading...' : form.picture ? 'Change picture' : 'Add picture'}
                    </button>
                </div>
                <div className="pb-6">
                    <label htmlFor="name" className={labelClass}>Name</label>
                    <input type="text" id="name" className="input-field" placeholder="John Smith"
                        value={form.name} onChange={e => setField('name', e.target.value)} />
                </div>
                <div className="pb-6">
                    <label htmlFor="about" className={labelClass}>About</label>
                    <textarea id="about" rows={3} className="input-field" placeholder="Something about you..."
                        value={form.about} onChange={e => setField('about', e.target.value)} />
                </div>
                <div className="pb-6">
                    <label htmlFor="lightning-address" className={labelClass}>Lightning address</label>
                    <input type="text" id="lightning-address" className="input-field" placeholder="john@getalby.com"
                        value={form.lud16} onChange={e => setField('lud16', e.target.value)} />
                    {!form.lud16 && (
                        <p className="mt-2 text-xs text-gray-500">
                            {nip05 ? `Where people can send you zaps. If this is blank, zaps here go to ${nip05}.`
                                : 'Where people can send you zaps.'}
                        </p>
                    )}
                </div>
            </fieldset>
            {unconfirmedRelays.length > 0 && (
                <div className="mb-4 p-4 rounded-lg border border-amber-500/40 bg-amber-500/10" role="alert">
                    <p className="text-sm text-amber-200 mb-3">
                        We found no existing profile, but couldn't reach {relayNames(unconfirmedRelays)}.
                        If you already have a profile there, saving now would replace it.
                    </p>
                    <button type="button" className="btn-secondary text-sm" disabled={busy} onClick={() => saveProfile(true)}>
                        Save anyway
                    </button>
                </div>
            )}
            <div className="flex justify-end gap-2">
                <button type="button" className="btn-secondary text-sm" onClick={onCancel} disabled={saving}>Cancel</button>
                <button type="submit" className="btn-primary text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                    disabled={busy || changedFields.length === 0}>
                    {saving ? 'Saving...' : unconfirmedRelays.length > 0 ? 'Check again and save' : 'Save'}
                </button>
            </div>
        </form>
    );
};

export default ProfileEditor;
