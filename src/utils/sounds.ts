let messageSentAudio: HTMLAudioElement | null = null;

export const playMessageSentSound = () => {
  try {
    if (!messageSentAudio) {
      messageSentAudio = new Audio('/sounds/message-sent.wav');
      messageSentAudio.volume = 0.5; // Set volume to 50%
    }
    
    // Reset audio to start if it's already playing
    messageSentAudio.currentTime = 0;
    messageSentAudio.play().catch(error => {
      console.error('Error playing sound:', error);
    });
  } catch (error) {
    console.error('Error initializing audio:', error);
  }
};

export const setMessageSoundVolume = (volume: number) => {
  if (messageSentAudio) {
    messageSentAudio.volume = Math.max(0, Math.min(1, volume));
  }
};