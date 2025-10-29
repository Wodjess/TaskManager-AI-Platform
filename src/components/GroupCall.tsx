import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Phone, PhoneOff, Mic, MicOff, Users, Video, VideoOff } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { ScrollArea } from '@/components/ui/scroll-area';

interface Participant {
  userId: string;
  username: string;
}

interface GroupCallProps {
  callId: string;
  currentUserId: string;
  currentUsername: string;
  onCallEnd: () => void;
}

const GroupCall = ({ callId, currentUserId, currentUsername, onCallEnd }: GroupCallProps) => {
  const { toast } = useToast();
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoEnabled, setIsVideoEnabled] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const remoteAudioRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const channelRef = useRef<any>(null);

  useEffect(() => {
    initializeCall();
    
    return () => {
      cleanup();
    };
  }, []);

  const initializeCall = async () => {
    try {
      // Get user media
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });
      
      setLocalStream(stream);
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      // Join the call
      await supabase.from('group_call_participants').insert({
        call_id: callId,
        user_id: currentUserId,
      });

      // Subscribe to participant changes
      subscribeToParticipants();
      subscribeToSignals();

      // Fetch existing participants
      await fetchParticipants();

    } catch (error) {
      console.error('Error initializing group call:', error);
      toast({
        title: 'Ошибка',
        description: 'Не удалось подключиться к звонку',
        variant: 'destructive',
      });
      onCallEnd();
    }
  };

  const fetchParticipants = async () => {
    const { data: participantsData } = await supabase
      .from('group_call_participants')
      .select('user_id')
      .eq('call_id', callId)
      .is('left_at', null);

    if (participantsData) {
      const userIds = participantsData.map(p => p.user_id).filter(id => id !== currentUserId);
      
      // Fetch usernames
      const { data: profiles } = await supabase
        .from('profiles')
        .select('user_id, username')
        .in('user_id', userIds);

      if (profiles) {
        const participantsList = profiles.map(p => ({
          userId: p.user_id,
          username: p.username || 'User',
        }));
        setParticipants(participantsList);

        // Create peer connections for existing participants (use deterministic offer rule)
        participantsList.forEach(participant => {
          const shouldOffer = currentUserId < participant.userId;
          createPeerConnection(participant.userId, participant.username, shouldOffer);
        });
      }
    }
  };

  const subscribeToParticipants = () => {
    const channel = supabase
      .channel(`group-call-${callId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'group_call_participants',
          filter: `call_id=eq.${callId}`,
        },
        async (payload) => {
          const newUserId = payload.new.user_id;
          if (newUserId === currentUserId) return;

          // Fetch new participant info
          const { data: profile } = await supabase
            .from('profiles')
            .select('username')
            .eq('user_id', newUserId)
            .single();

        if (profile) {
          const newParticipant = {
            userId: newUserId,
            username: profile.username || 'User',
          };
          
          setParticipants(prev => [...prev, newParticipant]);
          
          // Only create offer if current user's ID is less than new user's ID (to avoid double offers)
          if (currentUserId < newUserId) {
            createPeerConnection(newUserId, profile.username, true);
          } else {
            createPeerConnection(newUserId, profile.username, false);
          }

          toast({
            title: 'Участник присоединился',
            description: `${profile.username} присоединился к звонку`,
          });
        }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'group_call_participants',
          filter: `call_id=eq.${callId}`,
        },
        async (payload) => {
          if (payload.new.left_at) {
            const leftUserId = payload.new.user_id;
            setParticipants(prev => prev.filter(p => p.userId !== leftUserId));
            
            // Close peer connection and audio
            const pc = peerConnectionsRef.current.get(leftUserId);
            if (pc) {
              pc.close();
              peerConnectionsRef.current.delete(leftUserId);
            }
            
            const audioEl = remoteAudioRef.current.get(leftUserId);
            if (audioEl) {
              audioEl.srcObject = null;
              audioEl.remove();
              remoteAudioRef.current.delete(leftUserId);
            }
            
            remoteStreamsRef.current.delete(leftUserId);
          }
        }
      )
      .subscribe();

    channelRef.current = channel;
  };

  const subscribeToSignals = () => {
    const signalChannel = supabase
      .channel(`group-call-signals-${callId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'group_call_signals',
          filter: `call_id=eq.${callId}`,
        },
        async (payload) => {
          const { signal_type, signal_data, sender_id } = payload.new;
          
          // Ignore own signals
          if (sender_id === currentUserId) return;
          
          const pc = peerConnectionsRef.current.get(sender_id);
          if (!pc) return;

          try {
            switch (signal_type) {
              case 'offer':
                // Handle glare: if we already created a local offer, ignore this offer
                if (pc.signalingState === 'have-local-offer') {
                  console.log('Glare detected: ignoring remote offer while having local offer');
                  break;
                }
                await pc.setRemoteDescription(new RTCSessionDescription(signal_data));
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                
                await supabase.from('group_call_signals').insert([{
                  call_id: callId,
                  sender_id: currentUserId,
                  signal_type: 'answer',
                  signal_data: answer as any,
                }]);
                break;

              case 'answer':
                if (pc.signalingState === 'have-local-offer') {
                  await pc.setRemoteDescription(new RTCSessionDescription(signal_data));
                } else {
                  console.log('Ignoring answer in state:', pc.signalingState);
                }
                break;

              case 'ice-candidate':
                if (pc.remoteDescription) {
                  await pc.addIceCandidate(new RTCIceCandidate(signal_data));
                }
                break;
            }
          } catch (error) {
            console.error('Error handling signal:', error);
          }
        }
      )
      .subscribe();
  };

  const createPeerConnection = async (userId: string, username: string, shouldOffer: boolean = true) => {
    if (peerConnectionsRef.current.has(userId)) return;

    const configuration = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    };

    const pc = new RTCPeerConnection(configuration);
    peerConnectionsRef.current.set(userId, pc);

    // Add local stream
    if (localStream) {
      localStream.getTracks().forEach(track => {
        pc.addTrack(track, localStream);
      });
    }

    // Handle remote stream with audio element
    pc.ontrack = (event) => {
      console.log('Received remote track from:', username);
      const [remoteStream] = event.streams;
      remoteStreamsRef.current.set(userId, remoteStream);
      
      // Create or update audio element for this participant
      let audioEl = remoteAudioRef.current.get(userId);
      if (!audioEl) {
        audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        audioEl.muted = false;
        audioEl.volume = 1;
        document.body.appendChild(audioEl);
        remoteAudioRef.current.set(userId, audioEl);
      }
      audioEl.srcObject = remoteStream;
      const playPromise = audioEl.play?.();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise.catch((err: any) => console.warn('Autoplay prevented:', err));
      }
      
      // Trigger re-render
      setParticipants(prev => [...prev]);
    };

    // Handle ICE candidates
    pc.onicecandidate = async (event) => {
      if (event.candidate) {
        await supabase.from('group_call_signals').insert([{
          call_id: callId,
          sender_id: currentUserId,
          signal_type: 'ice-candidate',
          signal_data: event.candidate.toJSON() as any,
        }]);
      }
    };

    // Only create offer if we should (to avoid both peers sending offers)
    if (shouldOffer) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      
      await supabase.from('group_call_signals').insert([{
        call_id: callId,
        sender_id: currentUserId,
        signal_type: 'offer',
        signal_data: offer as any,
      }]);
    }
  };

  const toggleMute = () => {
    if (localStream) {
      const audioTrack = localStream.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        setIsMuted(!audioTrack.enabled);
      }
    }
  };

  const toggleVideo = async () => {
    if (!isVideoEnabled) {
      try {
        const videoStream = await navigator.mediaDevices.getUserMedia({ video: true });
        const videoTrack = videoStream.getVideoTracks()[0];
        
        if (localStream) {
          localStream.addTrack(videoTrack);
          
          // Add video track to all peer connections
          peerConnectionsRef.current.forEach(pc => {
            pc.addTrack(videoTrack, localStream);
          });
          
          setIsVideoEnabled(true);
        }
      } catch (error) {
        toast({
          title: 'Ошибка',
          description: 'Не удалось включить видео',
          variant: 'destructive',
        });
      }
    } else {
      const videoTrack = localStream?.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.stop();
        localStream?.removeTrack(videoTrack);
        setIsVideoEnabled(false);
      }
    }
  };

  const handleLeaveCall = async () => {
    // Update participant record
    await supabase
      .from('group_call_participants')
      .update({ left_at: new Date().toISOString() })
      .eq('call_id', callId)
      .eq('user_id', currentUserId);

    // Check if any participants remain
    const { data: remainingParticipants } = await supabase
      .from('group_call_participants')
      .select('id')
      .eq('call_id', callId)
      .is('left_at', null);

    // If no participants remain, end the call
    if (!remainingParticipants || remainingParticipants.length === 0) {
      await supabase
        .from('group_calls')
        .update({ is_active: false, ended_at: new Date().toISOString() })
        .eq('id', callId);
    }

    cleanup();
    onCallEnd();
  };

  const cleanup = () => {
    if (localStream) {
      localStream.getTracks().forEach(track => track.stop());
    }

    peerConnectionsRef.current.forEach(pc => pc.close());
    peerConnectionsRef.current.clear();
    remoteStreamsRef.current.clear();
    
    // Clean up audio elements
    remoteAudioRef.current.forEach(audioEl => {
      audioEl.srcObject = null;
      audioEl.remove();
    });
    remoteAudioRef.current.clear();

    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
    }
  };

  return (
    <div className="fixed inset-0 bg-background/95 backdrop-blur-sm z-50 flex flex-col p-4">
      <div className="bg-card rounded-lg shadow-lg w-full max-w-6xl mx-auto flex-1 flex flex-col p-6">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-2">
            <Users className="w-6 h-6" />
            <h2 className="text-2xl font-bold">Групповой звонок</h2>
            <span className="text-muted-foreground">
              ({participants.length + 1} участников)
            </span>
          </div>
        </div>

        <ScrollArea className="flex-1 mb-6">
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {/* Local video */}
            <div className="aspect-video bg-muted rounded-lg overflow-hidden relative">
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                className={cn('w-full h-full object-cover', !isVideoEnabled && 'hidden')}
              />
              {!isVideoEnabled && (
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <div className="w-16 h-16 rounded-full bg-primary/20 flex items-center justify-center mb-2">
                    <Phone className="w-8 h-8 text-primary" />
                  </div>
                  <span className="text-sm font-medium">{currentUsername} (Вы)</span>
                </div>
              )}
              {isMuted && (
                <div className="absolute top-2 right-2 bg-destructive rounded-full p-1">
                  <MicOff className="w-4 h-4 text-white" />
                </div>
              )}
            </div>

            {/* Remote participants */}
            {participants.map(participant => (
              <div key={participant.userId} className="aspect-video bg-muted rounded-lg overflow-hidden relative">
                <video
                  autoPlay
                  playsInline
                  ref={(el) => {
                    if (el) {
                      const stream = remoteStreamsRef.current.get(participant.userId);
                      if (stream) {
                        el.srcObject = stream;
                      }
                    }
                  }}
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <div className="w-16 h-16 rounded-full bg-secondary/20 flex items-center justify-center mb-2">
                    <Phone className="w-8 h-8 text-secondary" />
                  </div>
                  <span className="text-sm font-medium">{participant.username}</span>
                </div>
              </div>
            ))}
          </div>
        </ScrollArea>

        {/* Call controls */}
        <div className="flex justify-center gap-4">
          <Button
            variant={isMuted ? 'destructive' : 'outline'}
            size="lg"
            onClick={toggleMute}
            className="rounded-full w-14 h-14"
          >
            {isMuted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
          </Button>

          <Button
            variant={isVideoEnabled ? 'outline' : 'secondary'}
            size="lg"
            onClick={toggleVideo}
            className="rounded-full w-14 h-14"
          >
            {isVideoEnabled ? <Video className="w-6 h-6" /> : <VideoOff className="w-6 h-6" />}
          </Button>

          <Button
            variant="destructive"
            size="lg"
            onClick={handleLeaveCall}
            className="rounded-full w-14 h-14"
          >
            <PhoneOff className="w-6 h-6" />
          </Button>
        </div>
      </div>
    </div>
  );
};

export default GroupCall;