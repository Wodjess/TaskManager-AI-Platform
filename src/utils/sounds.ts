let messageSentAudio: HTMLAudioElement | null = null;
let messageReceivedAudio: HTMLAudioElement | null = null;
let incomingCallAudio: HTMLAudioElement | null = null;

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

export const playMessageReceivedSound = () => {
  try {
    if (!messageReceivedAudio) {
      messageReceivedAudio = new Audio('/sounds/message-received.wav');
      messageReceivedAudio.volume = 0.5; // Set volume to 50%
    }
    
    // Reset audio to start if it's already playing
    messageReceivedAudio.currentTime = 0;
    messageReceivedAudio.play().catch(error => {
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
  if (messageReceivedAudio) {
    messageReceivedAudio.volume = Math.max(0, Math.min(1, volume));
  }
};

export const playIncomingCallSound = () => {
  try {
    if (!incomingCallAudio) {
      incomingCallAudio = new Audio('/sounds/incoming-call.mp3');
      incomingCallAudio.volume = 0.7;
      incomingCallAudio.loop = true; // Loop until answered/rejected
    }
    
    incomingCallAudio.currentTime = 0;
    incomingCallAudio.play().catch(error => {
      console.error('Error playing incoming call sound:', error);
    });
  } catch (error) {
    console.error('Error initializing incoming call audio:', error);
  }
};

export const stopIncomingCallSound = () => {
  if (incomingCallAudio) {
    incomingCallAudio.pause();
    incomingCallAudio.currentTime = 0;
  }
};