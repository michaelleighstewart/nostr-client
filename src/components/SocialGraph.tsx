import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Network } from 'vis-network';
import { DataSet } from 'vis-data';
import { SimplePool, nip19 } from 'nostr-tools';
import Loading from './Loading';
import { getFollowedPubkeys, getUserPublicKey } from '../utils/profileUtils';
import { fetchLatest, toPubkey } from '../utils/relayPool';
import { loadMetadata } from '../utils/metadataLoader';
import { UserIcon } from '@heroicons/react/24/outline';
import { Link } from 'react-router-dom';
import { UserPlusIcon, UserMinusIcon } from '@heroicons/react/24/solid';
import { ChatBubbleLeftRightIcon } from '@heroicons/react/24/outline';
import NewMessageDialog from "./NewMessageDialog";
import { handleFollowUnfollow } from '../utils/followUtils';

const NODES_PER_LOAD = 10;
interface SocialGraphProps {
  keyValue: string;
  pool: SimplePool | null;
  nostrExists: boolean | null;
}

const SocialGraph: React.FC<SocialGraphProps> = ({ keyValue, pool, nostrExists }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const networkRef = useRef<HTMLDivElement>(null);
  const [network, setNetwork] = useState<Network | null>(null);
  const [graphData, setGraphData] = useState<{ nodes: DataSet<any>; edges: DataSet<any> } | null>(null);
  const [followingFollowingData, setFollowingFollowingData] = useState<{[key: string]: string[]}>({});
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(new Set());
  const [metadata, setMetadata] = useState<{[key: string]: any}>({});
  const [visibleNodesLimit, _setVisibleNodesLimit] = useState<number>(10);
  const [_hasMoreNodes, setHasMoreNodes] = useState<boolean>(false);
  const [_nodeWithMoreData, setNodeWithMoreData] = useState<string | null>(null);
  const [nodeVisibleLimits, setNodeVisibleLimits] = useState<{[key: string]: number}>({});
  const [selectedNode, setSelectedNode] = useState<any | null>(null);
  const [nodeFollowCounts, setNodeFollowCounts] = useState<{[key: string]: number}>({});
  const [modalImage, setModalImage] = useState<string | null>(null);
  const [isSecondDegreeFollow, setIsSecondDegreeFollow] = useState<boolean>(false);
  const [allFollows, setAllFollows] = useState<{[key: string]: string[]}>({});
  const [followingList, setFollowingList] = useState<string[]>([]);
  const [ownPubkey, setOwnPubkey] = useState<string>('');
  const [isFollowing, setIsFollowing] = useState<boolean>(false);
  const [isMessageDialogOpen, setIsMessageDialogOpen] = useState<boolean>(false);

  const isNetworkInitialized = useRef(false);
  const poolRef = useRef(pool);
  const keyValueRef = useRef(keyValue);

  const removeSecondDegreeNodes = (nodeId: string) => {
    if (!graphData) return;
  
    const nodesToRemove: string[] = [];
    const edgesToRemove: string[] = [];

    graphData.edges.forEach((edge: any) => {
      if (edge.from === nodeId) {
        if (edge.to !== keyValueRef.current) {
          nodesToRemove.push(edge.to);
          edgesToRemove.push(edge.id);
        }
      }
    });
    graphData.nodes.remove(nodesToRemove);
    graphData.edges.remove(edgesToRemove);

    setGraphData({ ...graphData });
    if (network) {
      network.setData(graphData);
      network.redraw();
    }
  };

  const handleNodeClick = async (nodeId: string) => {
    const pk = await getUserPublicKey(nostrExists ?? false, keyValue);
 
    setExpandedNodes(prev => {
      const newSet = new Set(prev);
      if (newSet.has(nodeId)) {
        newSet.delete(nodeId);
      } else {
        newSet.add(nodeId);
      }
      return newSet;
    });

    const nodeData = graphData?.nodes.get(nodeId);
    setSelectedNode(nodeData);
    const isSecondDegree = nodeId !== pk && !graphData?.edges.get({
      filter: (edge: any) => edge.from === pk && edge.to === nodeId
    }).length;
    setIsSecondDegreeFollow(isSecondDegree);

    if (!expandedNodes.has(nodeId)) {
      const nodeNpub = nip19.npubEncode(nodeId);
      try {
        const apiGraphData = await fetchSocialGraph(nodeNpub);
        if (apiGraphData) {
          //michael - removed updating graph until user initiates
          //updateGraphWithNewData(apiGraphData, nodeId);
          setNodeFollowCounts(prev => ({
            ...prev,
            [nodeId]: apiGraphData.follows.length
          }));
          setAllFollows(prevAllFollows => ({
            ...prevAllFollows,
            [nodeId]: apiGraphData.follows.map((follow: any) => follow.pubkey)
          }));
        }
      } catch (error) {
        console.error('Error fetching data for clicked node:', error);
      }
    }
    setIsFollowing(followingList.includes(nodeId));
  };

  const updateGraphWithNewData = (apiGraphData: any, clickedNodeId: string, newLimit?: number) => {
    if (!graphData) return;
    const updatedNodes = new DataSet(graphData.nodes.get());
    const updatedEdges = new DataSet(graphData.edges.get());
    const currentLimit = newLimit || nodeVisibleLimits[clickedNodeId] || 0;
    const visibleFollows = apiGraphData.follows.slice(0, currentLimit);
    setHasMoreNodes(apiGraphData.follows.length > currentLimit);
    setNodeWithMoreData(apiGraphData.follows.length > currentLimit ? clickedNodeId : null);
    const isSecondDegreeFollow = !updatedNodes.get(clickedNodeId);
  
    if (!isSecondDegreeFollow && !updatedNodes.get(clickedNodeId)) {
      updatedNodes.add({
        id: clickedNodeId,
        label: apiGraphData.user.name || nip19.npubEncode(clickedNodeId).slice(0, 8),
        shape: 'circularImage',
        image: apiGraphData.user.picture || '/ostrich.png',
        size: 20,
        font: { color: 'white' },
      });
    }

    if (!isSecondDegreeFollow) {    
      for (const follow of visibleFollows) {
        if (!updatedNodes.get(follow.pubkey)) {
          updatedNodes.add({
            id: follow.pubkey,
            label: follow.name || nip19.npubEncode(follow.pubkey).slice(0, 8),
            image: follow.picture || '/ostrich.png',
            size: 15,
            font: { color: 'white' }
          });
        }
    
        const edgeId = `${clickedNodeId}-${follow.pubkey}`;
        if (!updatedEdges.get(edgeId)) {
          updatedEdges.add({
            id: edgeId,
            from: clickedNodeId,
            to: follow.pubkey
          });
        }
      }
    }

    updatedNodes.forEach((existingNode: any) => {
      if (existingNode.id !== clickedNodeId) {
        visibleFollows.forEach((follow: any) => {
          if (followingFollowingData[existingNode.id]?.includes(follow.pubkey)) {
            const edgeId = `${existingNode.id}-${follow.pubkey}`;
            if (!updatedEdges.get(edgeId)) {
              updatedEdges.add({
                id: edgeId,
                from: existingNode.id,
                to: follow.pubkey
              });
            }
          }
        });
      }
    });
    visibleFollows.forEach((existingNode: any) => {
      if (existingNode.pubkey !== clickedNodeId) {
        for (var key in allFollows) {
          if (allFollows.hasOwnProperty(key)) {
            const follows = allFollows[key];
            if (follows.includes(existingNode.pubkey)) {
              const edgeId = `${key}-${existingNode.pubkey}`;
              if (!updatedEdges.get(edgeId)) {
                updatedEdges.add({
                  id: edgeId,
                  from: key,
                  to: existingNode.pubkey
                });
              }
            }
          }
        }

      }
    })

    if (!isSecondDegreeFollow) {
      setMetadata(prevMetadata => ({
        ...prevMetadata,
        [clickedNodeId]: {
          name: apiGraphData.user.name,
          picture: apiGraphData.user.picture
        },
        ...apiGraphData.follows.reduce((acc: any, follow: any) => {
          acc[follow.pubkey] = {
            name: follow.name,
            picture: follow.picture
          };
          return acc;
        }, {})
      }));
      setGraphData({ nodes: updatedNodes, edges: updatedEdges });
      if (network) {
        network.setData({ nodes: updatedNodes, edges: updatedEdges });
        network.redraw();
      }
    }
  };

  const loadMoreNodes = async (nodeId: string) => {
    const newLimit = (nodeVisibleLimits[nodeId] || 0) + NODES_PER_LOAD;
    setNodeVisibleLimits(prev => ({
      ...prev,
      [nodeId]: newLimit
    }));
    const nodeNpub = nip19.npubEncode(nodeId);
    
    try {
      const apiGraphData = await fetchSocialGraph(nodeNpub);
      if (apiGraphData) {
        updateGraphWithNewData(apiGraphData, nodeId, newLimit);
        setAllFollows(prevAllFollows => ({
          ...prevAllFollows,
          [nodeId]: apiGraphData.follows.map((follow: any) => follow.pubkey)
        }));
      } else {
        console.error('Failed to fetch additional graph data');
      }
    } catch (error) {
      console.error('Error fetching additional graph data:', error);
    }
  };

  useEffect(() => {
    const fetchFollowingList = async () => {
      if (!pool) return;
      const pubkey = await getUserPublicKey(nostrExists ?? false, keyValue);
      
      setOwnPubkey(pubkey);
      setFollowingList(getFollowedPubkeys(await fetchLatest(pool, { kinds: [3], authors: [pubkey] })));
    };
  
    fetchFollowingList();
  }, [pool, keyValue, nostrExists]);

  const handleFollow = async () => {
    if (!pool || !selectedNode) return;
    const success = await handleFollowUnfollow(pool, nostrExists ?? false, keyValue, nip19.npubEncode(selectedNode.id), false, followingList);
    if (success) {
      setFollowingList(prevList => [...prevList, selectedNode.id]);
      setIsFollowing(true);
    }
  };
  
  const handleUnfollow = async () => {
    if (!pool || !selectedNode) return;
    const success = await handleFollowUnfollow(pool, nostrExists ?? false, keyValue, nip19.npubEncode(selectedNode.id),
      true, followingList);
  if (success) {
      setFollowingList(prevList => prevList.filter(pk => pk !== selectedNode.id));
      setIsFollowing(false);
  }
  };

  const fetchSocialGraph = async (npub: string) => {
    if (!pool) throw new Error('Not connected to any relays');
    const pubkey = toPubkey(npub)!;
    const follows = getFollowedPubkeys(await fetchLatest(pool, { kinds: [3], authors: [pubkey] }))
      .filter(pk => pk !== pubkey);
    const profiles = await loadMetadata(pool, [pubkey, ...follows]);
    const toUser = (pk: string) => ({ pubkey: pk, name: profiles[pk]?.name, picture: profiles[pk]?.picture });
    return { user: toUser(pubkey), follows: follows.map(toUser) };
  };

  const updateGraph = useCallback(() => {
    if (!graphData) return;

    const nodesToRemove = graphData.nodes.get().filter((node: { id: string | string[]; }) => node.id.includes("-")).map((node: { id: any; }) => node.id);
    const edgesToRemove = graphData.edges.get().filter((edge: { id: string | string[]; }) => edge.id.includes("_")).map((edge: { id: any; }) => edge.id);
    graphData.nodes.remove(nodesToRemove);
    graphData.edges.remove(edgesToRemove);

    expandedNodes.forEach(nodeId => {
      if (followingFollowingData[nodeId]) {
        followingFollowingData[nodeId].forEach(pubkey => {
          const existingNode = graphData.nodes.get(pubkey);
          if (existingNode) {
            if (!graphData.edges.get(nodeId + "-" + pubkey)) {
              graphData.edges.add({
                from: nodeId,
                to: pubkey,
                id: nodeId + "-" + pubkey
              });
            }
          } else {
            graphData.nodes.add({
              id: pubkey,
              label: metadata[pubkey]?.name || nip19.npubEncode(pubkey).slice(0, 8),
              shape: 'circularImage',
              image: metadata[pubkey]?.picture || '/ostrich.png',
              size: 15,
              font: { color: 'white' },
            });
            graphData.edges.add({
              from: nodeId,
              to: pubkey,
              id: nodeId + "-" + pubkey
            });
          }
        });
      }
    });
    if (network) {
      network.setData(graphData);
      network.redraw();
    }
  }, [graphData, expandedNodes, followingFollowingData, metadata, network]);
  
  useEffect(() => {
    updateGraph();
  }, [expandedNodes, updateGraph, metadata]);
  
  useEffect(() => {
    if (network && graphData) {
      network.on("click", (params) => {
        if (params.nodes.length > 0) {
          handleNodeClick(params.nodes[0]);
        }
      });
    }
    return () => {
      if (network) {
        network.off("click");
      }
    };
  }, [network, graphData, handleNodeClick]);

  useEffect(() => {
    poolRef.current = pool;
    keyValueRef.current = keyValue;
    const fetchData = async () => {
      if (!pool) {
        setError('Pool is not initialized');
        setLoading(false);
        return;
      }

      try {
        const userPubkey = await getUserPublicKey(nostrExists ?? false, keyValue)
        const userNpub = nip19.npubEncode(userPubkey);

        const apiGraphData = await fetchSocialGraph(userNpub);

        if (apiGraphData) {
          const nodes = new DataSet();
          const edges = new DataSet();
          setNodeVisibleLimits({
            [apiGraphData.user.pubkey]: 0
          });
          setAllFollows(prevAllFollows => ({
            ...prevAllFollows,
            [userPubkey]: apiGraphData.follows.map((follow: any) => follow.pubkey)
          }));
          const metadataMap: {[key: string]: any} = {};
          if (!nodes.get(apiGraphData.user.pubkey)) {
            nodes.add({
              id: apiGraphData.user.pubkey,
              label: (apiGraphData.user?.name || nip19.npubEncode(apiGraphData.user.pubkey).slice(0, 8)) + ' (You)',
              shape: 'circularImage',
              image: apiGraphData.user?.picture || '/ostrich.png',
              size: 20,
              font: { color: 'white' },
            } as any);
          }
          metadataMap[apiGraphData.user.pubkey] = {
            name: apiGraphData.user?.name,
            picture: apiGraphData.user?.picture
          };
          const visibleFollows = apiGraphData.follows.slice(0, visibleNodesLimit);
          setHasMoreNodes(apiGraphData.follows.length > visibleNodesLimit);
          for (const follow of visibleFollows) {
            nodes.add({
              id: follow.pubkey,
              label: follow.name || nip19.npubEncode(follow.pubkey).slice(0, 8),
              shape: 'circularImage',
              image: follow.picture || '/ostrich.png',
              size: 20,
              font: { color: 'white' }
            } as any);

            edges.add({
              id: `${apiGraphData.user.pubkey}-${follow.pubkey}`,
              from: apiGraphData.user.pubkey,
              to: follow.pubkey
            } as any);

            metadataMap[follow.pubkey] = {
              name: follow.name,
              picture: follow.picture
            };
          }

          setFollowingFollowingData(prevData => ({
            ...prevData,
            [apiGraphData.user.pubkey]: apiGraphData.follows.map((follow: any) => follow.pubkey)
          }));
          setMetadata(metadataMap);
          setGraphData({ nodes, edges });
          setLoading(false);

          // Set the root node as the selected node on first load
          const rootNode = nodes.get(apiGraphData.user.pubkey);
          setSelectedNode(rootNode);
          
          // Set the initial following count for the root node
          setNodeFollowCounts({
            [apiGraphData.user.pubkey]: apiGraphData.follows.length
          });
        }
      } catch (err) {
        console.error('Error fetching data:', err);
        setError('Error fetching data');
        setLoading(false);
      }
    };

    fetchData();
  }, [pool, keyValue, nostrExists]);

  useEffect(() => {
    if (graphData && networkRef.current && !isNetworkInitialized.current) {
      const options = {
        nodes: {
          shape: 'circularImage',
          borderWidth: 2,
          borderWidthSelected: 4,
          size: 30,
          font: { color: 'white' }
        },
        edges: {
          width: 1,
          color: { color: 'rgba(255,255,255,0.5)' }
        },
        physics: {
          enabled: true,
          stabilization: {
            enabled: true,
            iterations: 200,
            updateInterval: 50,
            onlyDynamicEdges: false,
            fit: true
          },
          barnesHut: {
            gravitationalConstant: -2000,
            centralGravity: 0.3,
            springLength: 95,
            springConstant: 0.04,
            damping: 0.09
          },
          minVelocity: 0.75
        },
        interaction: {
          hover: true,
          hoverConnectedEdges: true,
          selectConnectedEdges: true,
          dragNodes: true,
          dragView: true
        }
      };
  
      const container = networkRef.current;
      const newNetwork = new Network(container, graphData, options);
      setNetwork(newNetwork);
  
      newNetwork.once("stabilizationIterationsDone", function () {
        newNetwork.setOptions({ physics: { enabled: false } });
        newNetwork.fit();
      });
  
      newNetwork.on("click", function (params) {
        if (params.nodes.length > 0) {
          handleNodeClick(params.nodes[0]);
        }
      });
  
      isNetworkInitialized.current = true;
    }
  }, [graphData]);
  
  useEffect(() => {
    if (network && graphData && isNetworkInitialized.current) {
      network.setData(graphData);
    }
  }, [network, graphData]);

  const handleImageClick = (imageSrc: string) => {
    setModalImage(imageSrc);
  };

  if (loading) {
    return (
      <div className="h-screen flex flex-col items-center justify-center">
        <Loading vCentered={false} />
        <p className="mt-2 text-sm text-gray-500">
          Loading social graph...
        </p>
      </div>
    );
  }

  if (error) {
    return <div>{error}</div>;
  }

  return (
    <div className="pt-4 pb-20 md:pb-8">
      <div ref={networkRef} style={{ height: '600px', width: '100%', border: 'solid', color: 'light-gray' }}></div>
      {selectedNode && (
        <div className="card mt-4 p-4 justify-center">
          <div className="pt-4 pb-4 flex flex-col items-center">
            <h3 className="text-xl font-bold mb-2 text-center">{selectedNode.label}</h3>
            <img 
              src={selectedNode.image} 
              alt={selectedNode.label} 
              className="w-[64px] h-[64px] rounded-full object-cover mb-2 cursor-pointer" 
              onClick={() => handleImageClick(selectedNode.image)}
            />
            <Link 
              to={`/profile/${nip19.npubEncode(selectedNode.id)}`}
              className="btn-primary mt-4 mb-4 flex items-center justify-center"
            >
              <UserIcon className="h-5 w-5 mr-2" />
              View Profile
            </Link>
            {selectedNode.id !== ownPubkey && (
            <div className="flex space-x-4">
              {!isFollowing ? (
                <button
                  onClick={handleFollow}
                  className="btn-primary flex items-center justify-center"
                >
                  <UserPlusIcon className="h-5 w-5 mr-2" />
                  Follow
                </button>
              ) : (
                <button
                  onClick={handleUnfollow}
                  className="flex items-center justify-center px-4 py-2 bg-red-500 text-white rounded hover:bg-red-600 transition duration-200 font-medium"
                >
                  <UserMinusIcon className="h-5 w-5 mr-2" />
                  Unfollow
                </button>
              )}
              <button
                onClick={() => setIsMessageDialogOpen(true)}
                className="btn-primary flex items-center justify-center"
              >
                <ChatBubbleLeftRightIcon className="h-5 w-5 mr-2" />
                Message
              </button>
            </div>
            )}
          </div>
          <div className="flex flex-col space-y-4 rounded-lg relative my-4">
            <div className="border border-[var(--color-border)] p-4 rounded-lg py-4">
                <p className="text-sm text-gray-400 whitespace-nowrap text-center">
                  {isSecondDegreeFollow 
                    ? "The social graph currently only supports two degrees of separation"
                    : `Following: ${nodeFollowCounts[selectedNode.id] || 0} (Showing ${graphData?.edges.get({filter: edge => edge.from === selectedNode.id}).length || 0})`
                  }
                </p>
              {!isSecondDegreeFollow && (
                <div className="flex justify-center space-x-4 mt-4">
                  <button
                    onClick={() => loadMoreNodes(selectedNode.id)}
                    disabled={nodeFollowCounts[selectedNode.id] === graphData?.edges.get({filter: edge => edge.from === selectedNode.id}).length}
                    className={`btn-primary flex items-center justify-center ${
                      nodeFollowCounts[selectedNode.id] === graphData?.edges.get({filter: edge => edge.from === selectedNode.id}).length
                        ? 'opacity-50 cursor-not-allowed'
                        : ''
                    }`}
                  >
                    {nodeFollowCounts[selectedNode.id] === graphData?.edges.get({filter: edge => edge.from === selectedNode.id}).length
                      ? 'No more to show'
                      : graphData?.edges.get({filter: edge => edge.from === selectedNode.id}).length === 0
                        ? 'Show 10'
                        : `Show ${NODES_PER_LOAD} More`}
                  </button>
                  <button
                    onClick={() => removeSecondDegreeNodes(selectedNode.id)}
                    className="btn-ghost px-6 py-2"
                  >
                    Hide
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {modalImage && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50" onClick={() => setModalImage(null)}>
          <img src={modalImage} alt="Enlarged profile" className="max-w-full max-h-full object-contain" />
        </div>
      )}
      {selectedNode && (
      <NewMessageDialog
        isOpen={isMessageDialogOpen}
        onClose={() => setIsMessageDialogOpen(false)}
        initialRecipientNpub={selectedNode.id}
        pool={pool}
        keyValue={keyValue}
        nostrExists={nostrExists}
      />
    )}
    </div>
  );
};
export default SocialGraph;
