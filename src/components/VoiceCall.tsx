import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Phone, PhoneOff, Mic, MicOff, Video, VideoOff } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';

interface VoiceCallProps {
  currentUserId: string;
  targetUserId: string;
  targetUsername: string;
  onCallEnd: () => void;
  isIncoming?: boolean;
}

const VoiceCall = ({ currentUserId, targetUserId, targetUsername, onCallEnd, isIncoming = false }: VoiceCallProps) => {
  const { toast } = useToast();
  const [callStatus, setCallStatus] = useState<'connecting' | 'connected' | 'ended'>('connecting');
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoEnabled, setIsVideoEnabled] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const channelRef = useRef<any>(null);

  useEffect(() => {
    initializeCall();
    
    return () => {
      cleanup();
    };
  }, []);

  const initializeCall = async () => {
    try {
      // Get user media (audio only by default)
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });
      
      setLocalStream(stream);
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      // Create peer connection
      const configuration = {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
        ],
      };
      
      const pc = new RTCPeerConnection(configuration);
      peerConnectionRef.current = pc;

      // Add local stream tracks
      stream.getTracks().forEach(track => {
        pc.addTrack(track, stream);
      });

      // Handle remote stream
      pc.ontrack = (event) => {
        const [remoteStream] = event.streams;
        setRemoteStream(remoteStream);
        if (remoteVideoRef.current) {
          remoteVideoRef.current.srcObject = remoteStream;
        }
      };

      // Handle ICE candidates
      pc.onicecandidate = async (event) => {
        if (event.candidate) {
          const candidateData = event.candidate.toJSON();
          await supabase.from('call_signals').insert([{
            caller_id: currentUserId,
            receiver_id: targetUserId,
            signal_type: 'ice-candidate',
            signal_data: candidateData as any,
          }]);
        }
      };

      // Handle connection state changes
      pc.onconnectionstatechange = () => {
        console.log('Connection state:', pc.connectionState);
        if (pc.connectionState === 'connected') {
          setCallStatus('connected');
          toast({
            title: 'Звонок подключен',
            description: `Вы на связи с ${targetUsername}`,
          });
        } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
          handleCallEnd();
        }
      };

      // Subscribe to signals
      subscribeToSignals();

      if (!isIncoming) {
        // Create and send offer
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        
        await supabase.from('call_signals').insert([{
          caller_id: currentUserId,
          receiver_id: targetUserId,
          signal_type: 'offer',
          signal_data: offer as any,
        }]);
      } else {
        // Receiver: fetch the latest offer and respond
        const { data: lastOffer } = await supabase
          .from('call_signals')
          .select('signal_data')
          .eq('caller_id', targetUserId)
          .eq('receiver_id', currentUserId)
          .eq('signal_type', 'offer')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (lastOffer?.signal_data) {
          await pc.setRemoteDescription(new RTCSessionDescription(lastOffer.signal_data as any));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);

          await supabase.from('call_signals').insert([{
            caller_id: currentUserId,
            receiver_id: targetUserId,
            signal_type: 'answer',
            signal_data: answer as any,
          }]);
        }
      }
    } catch (error) {
      console.error('Error initializing call:', error);
      toast({
        title: 'Ошибка',
        description: 'Не удалось получить доступ к микрофону',
        variant: 'destructive',
      });
      onCallEnd();
    }
  };

  const subscribeToSignals = () => {
    const channel = supabase
      .channel(`call-signals-${currentUserId}-${targetUserId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'call_signals',
          filter: `receiver_id=eq.${currentUserId}`,
        },
        async (payload) => {
          const { signal_type, signal_data, caller_id } = payload.new;
          
          if (caller_id !== targetUserId) return;

          const pc = peerConnectionRef.current;
          if (!pc) return;

          try {
            switch (signal_type) {
              case 'offer':
                await pc.setRemoteDescription(new RTCSessionDescription(signal_data as any));
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                
                await supabase.from('call_signals').insert([{
                  caller_id: currentUserId,
                  receiver_id: targetUserId,
                  signal_type: 'answer',
                  signal_data: answer as any,
                }]);
                break;

              case 'answer':
                await pc.setRemoteDescription(new RTCSessionDescription(signal_data as any));
                break;

              case 'ice-candidate':
                await pc.addIceCandidate(new RTCIceCandidate(signal_data as any));
                break;

              case 'call-end':
                handleCallEnd();
                break;
            }
          } catch (error) {
            console.error('Error handling signal:', error);
          }
        }
      )
      .subscribe();

    channelRef.current = channel;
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
        const videoStream = await navigator.mediaDevices.getUserMedia({
          video: true,
        });
        
        const videoTrack = videoStream.getVideoTracks()[0];
        if (peerConnectionRef.current && localStream) {
          // Replace audio-only stream with video stream
          const sender = peerConnectionRef.current.getSenders().find(s => s.track?.kind === 'video');
          if (sender) {
            await sender.replaceTrack(videoTrack);
          } else {
            peerConnectionRef.current.addTrack(videoTrack, localStream);
          }
          
          localStream.addTrack(videoTrack);
          setIsVideoEnabled(true);
        }
      } catch (error) {
        console.error('Error enabling video:', error);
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

  const handleCallEnd = async () => {
    setCallStatus('ended');
    
    // Send call end signal
    await supabase.from('call_signals').insert([{
      caller_id: currentUserId,
      receiver_id: targetUserId,
      signal_type: 'call-end',
      signal_data: {},
    }]);

    cleanup();
    onCallEnd();
  };

  const cleanup = () => {
    if (localStream) {
      localStream.getTracks().forEach(track => track.stop());
    }
    
    if (peerConnectionRef.current) {
      peerConnectionRef.current.close();
    }

    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
    }
  };

  return (
    <div className="fixed inset-0 bg-background/95 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-card rounded-lg shadow-lg w-full max-w-4xl p-6">
        <div className="text-center mb-4">
          <h2 className="text-2xl font-bold">{targetUsername}</h2>
          <p className="text-muted-foreground">
            {callStatus === 'connecting' && 'Подключение...'}
            {callStatus === 'connected' && 'На связи'}
            {callStatus === 'ended' && 'Звонок завершен'}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4 mb-6">
          {/* Remote video/avatar */}
          <div className="aspect-video bg-muted rounded-lg overflow-hidden relative">
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className={cn(
                'w-full h-full object-cover',
                !remoteStream && 'hidden'
              )}
            />
            {!remoteStream && (
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="w-24 h-24 rounded-full bg-primary/20 flex items-center justify-center">
                  <Phone className="w-12 h-12 text-primary" />
                </div>
              </div>
            )}
          </div>

          {/* Local video/avatar */}
          <div className="aspect-video bg-muted rounded-lg overflow-hidden relative">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={cn(
                'w-full h-full object-cover',
                !isVideoEnabled && 'hidden'
              )}
            />
            {!isVideoEnabled && (
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="w-24 h-24 rounded-full bg-secondary/20 flex items-center justify-center">
                  <Phone className="w-12 h-12 text-secondary" />
                </div>
              </div>
            )}
          </div>
        </div>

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
            onClick={handleCallEnd}
            className="rounded-full w-14 h-14"
          >
            <PhoneOff className="w-6 h-6" />
          </Button>
        </div>
      </div>
    </div>
  );
};

export default VoiceCall;
