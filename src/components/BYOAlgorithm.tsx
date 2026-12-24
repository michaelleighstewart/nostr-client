import React, { useState, useEffect } from 'react';
import { SimplePool } from 'nostr-tools';
import Loading from './Loading';
import { AlgorithmSettings, getAlgorithms, saveAlgorithm } from '../utils/algoStorage';
import { showCustomToast } from "./CustomToast";
import { getUserPublicKey } from '../utils/profileUtils';
import { PlusCircleIcon } from '@heroicons/react/24/outline';

interface BYOAlgorithmProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

const BYOAlgorithm: React.FC<BYOAlgorithmProps> = ({ keyValue, nostrExists }) => {
  const [loading, setLoading] = useState(true);
  const [userPublicKey, setUserPublicKey] = useState<string | null>(null);
  const [algorithms, setAlgorithms] = useState<AlgorithmSettings[]>([]);
  const [selectedAlgorithm, setSelectedAlgorithm] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);

  useEffect(() => {
    const fetchUserPublicKey = async () => {
      const pubkey = await getUserPublicKey(nostrExists ?? false, keyValue);
      setUserPublicKey(pubkey)
      setLoading(false);
    };

    fetchUserPublicKey();
  }, [nostrExists, keyValue]);

  useEffect(() => {
    if (!userPublicKey) return;
    const saved = getAlgorithms(userPublicKey);
    setAlgorithms(saved);
    setSelectedAlgorithm(saved[0]?.algoId ?? null);
  }, [userPublicKey]);

  const handleSettingChange = (setting: keyof AlgorithmSettings, value: number | boolean | string) => {
    if (isCreatingNew) {
      setAlgorithms(prevAlgorithms => [
        ...prevAlgorithms.slice(0, -1),
        { ...prevAlgorithms[prevAlgorithms.length - 1], [setting]: value }
      ]);
    } else {
      setAlgorithms(prevAlgorithms => 
        prevAlgorithms.map(algo => 
          algo.algoId === selectedAlgorithm ? { ...algo, [setting]: value } : algo
        )
      );
    }
    if (setting === 'name') {
      setNameError(value ? null : 'Algorithm name is required');
    }
  };

  const handleSaveSettings = () => {
    if (!userPublicKey) return;
  
    const algorithmToSave = isCreatingNew ? algorithms[algorithms.length - 1] : algorithms.find(algo => algo.algoId === selectedAlgorithm);
    if (!algorithmToSave) return;
  
    if (!algorithmToSave.name.trim()) {
      setNameError('Algorithm name is required');
      return;
    }
  
    try {
      const saved = saveAlgorithm(userPublicKey, algorithmToSave);
      setAlgorithms(getAlgorithms(userPublicKey));
      setSelectedAlgorithm(saved.algoId);
      setIsCreatingNew(false);
      showCustomToast('Algorithm saved successfully!', 'success');
    } catch (error) {
      console.error('Error saving algorithm:', error);
      showCustomToast('Failed to save algorithm. Please try again.', 'error');
    }
  };

  const handleCancel = () => {
    setIsCreatingNew(false);
    setAlgorithms(prevAlgorithms => prevAlgorithms.filter(algo => algo.algoId !== 'new'));
    setSelectedAlgorithm(algorithms[0]?.algoId || null);
  };

  const handleAddNew = () => {
    const newAlgorithm: AlgorithmSettings = {
      algoId: 'new',
      name: '',
      byoDegrees: 1,
      byoPosts: true,
      byoReposts: true,
      byoReplies: true,
      basedOn: 'Following',
    };
    setSelectedAlgorithm(null);
    setIsCreatingNew(true);
    setAlgorithms(prevAlgorithms => [...prevAlgorithms, newAlgorithm]);
  };

  if (loading) {
    return <Loading vCentered={false} />;
  }

  const currentAlgorithm = isCreatingNew 
  ? algorithms[algorithms.length - 1] 
  : (selectedAlgorithm 
    ? algorithms.find(algo => algo.algoId === selectedAlgorithm) 
    : algorithms[0]) || { name: '', byoDegrees: 1, byoPosts: true, byoReposts: true, byoReplies: false, basedOn: 'Following' };

  return (
    <div className="pt-4 pb-20 md:pb-8 px-4 max-w-2xl mx-auto">
      {!isCreatingNew && (
      <div className="mb-4">
        <label className="block text-sm font-medium mb-2">Select Algorithm</label>
        <div className="flex items-center space-x-2">
          <select
            value={selectedAlgorithm || ''}
            onChange={(e) => setSelectedAlgorithm(e.target.value)}
            className={`input-field flex-grow ${algorithms.length === 0 ? 'opacity-50 cursor-not-allowed' : ''}`}
            disabled={algorithms.length === 0}
          >
            {algorithms.length === 0 ? (
              <option value="">No algorithms available</option>
            ) : (
              algorithms.filter(algo => algo.algoId !== 'new').map(algo => (
                <option key={algo.algoId} value={algo.algoId}>{algo.name || 'Unnamed Algorithm'}</option>
              ))
            )}
          </select>
          <PlusCircleIcon
            onClick={handleAddNew}
            className="h-6 w-6 text-violet-500 cursor-pointer hover:text-white transition duration-200"
            title="Create New Algorithm"
          />
        </div>
      </div>
    )}
      {(algorithms.length > 0 || isCreatingNew) && (
        <div className="space-y-6">
          <div className="py-2">
            <label className="block text-sm font-medium mb-2">Algorithm Name*</label>
            <input
              type="text"
              value={currentAlgorithm.name}
              onChange={(e) => handleSettingChange('name', e.target.value)}
              className={`input-field ${nameError ? 'border-red-500' : ''}`}
              placeholder="Enter algorithm name"
            />
            {nameError && <p className="text-red-500 text-sm mt-1">{nameError}</p>}
          </div>
          <div className="py-2">
            <label className="block text-sm font-medium mb-2">Based On</label>
            <select
              value={currentAlgorithm.basedOn}
              onChange={(e) => handleSettingChange('basedOn', e.target.value)}
              className="input-field"
            >
              <option value="Following">Following</option>
            </select>
          </div>
          <div className="py-2">
            <label className="block text-sm font-medium mb-2">Degrees of Separation</label>
            <input
              type="number"
              min="1"
              max="2"
              value={currentAlgorithm.byoDegrees}
              onChange={(e) => handleSettingChange('byoDegrees', parseInt(e.target.value))}
              className="input-field"
            />
          </div>
          <div className="card p-8 relative">
            <span className="absolute -top-3 left-3 bg-[var(--color-bg-card)] p-2 text-med font-medium">Include</span>
            <div className="space-y-2">
              {['byoPosts', 'byoReposts', 'byoReplies'].map((setting) => (
                <div key={setting} className="flex items-center">
                  <input
                    type="checkbox"
                    id={setting}
                    checked={!!(currentAlgorithm as AlgorithmSettings)[setting as keyof AlgorithmSettings]}
                    onChange={(e) => handleSettingChange(setting as keyof AlgorithmSettings, e.target.checked)}
                    className="mr-2"
                  />
                  <label htmlFor={setting} className="text-sm font-medium">
                    {setting.slice(3)}
                  </label>
                </div>
              ))}
            </div>
          </div>
          <div className="flex space-x-4 pt-4">
            <button
              onClick={handleSaveSettings}
              className="btn-primary flex-1 mr-2"
              disabled={!currentAlgorithm.name?.trim()}
            >
              {isCreatingNew ? 'Create Algorithm' : 'Update Algorithm'}
            </button>
            {isCreatingNew && (
              <button
                onClick={handleCancel}
                className="btn-secondary flex-1"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default BYOAlgorithm;