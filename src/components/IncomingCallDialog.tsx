import { Phone, PhoneOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

interface IncomingCallDialogProps {
  open: boolean;
  callerUsername: string;
  onAccept: () => void;
  onReject: () => void;
}

const IncomingCallDialog = ({ open, callerUsername, onAccept, onReject }: IncomingCallDialogProps) => {
  return (
    <AlertDialog open={open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <div className="w-12 h-12 rounded-full bg-primary/20 flex items-center justify-center animate-pulse">
              <Phone className="w-6 h-6 text-primary" />
            </div>
            Входящий звонок
          </AlertDialogTitle>
          <AlertDialogDescription className="text-lg">
            <strong>{callerUsername}</strong> звонит вам
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex flex-row gap-4 justify-center">
          <Button
            variant="destructive"
            size="lg"
            onClick={onReject}
            className="rounded-full w-16 h-16"
          >
            <PhoneOff className="w-8 h-8" />
          </Button>
          <Button
            variant="default"
            size="lg"
            onClick={onAccept}
            className="rounded-full w-16 h-16 bg-green-600 hover:bg-green-700"
          >
            <Phone className="w-8 h-8" />
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

export default IncomingCallDialog;
