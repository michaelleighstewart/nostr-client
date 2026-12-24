import React from 'react';
import { AlgorithmSettings } from '../utils/algoStorage';
import { describeAlgorithm } from '../utils/algoDescription';

const AlgorithmDetails: React.FC<{ algorithm: AlgorithmSettings }> = ({ algorithm }) => (
  <dl className="space-y-2 text-sm">
    {describeAlgorithm(algorithm).map(({ label, value }) => (
      <div key={label} className="sm:flex sm:gap-3">
        <dt className="text-gray-400 sm:w-40 shrink-0">{label}</dt>
        <dd className="min-w-0 break-words">{value}</dd>
      </div>
    ))}
  </dl>
);

export default AlgorithmDetails;
