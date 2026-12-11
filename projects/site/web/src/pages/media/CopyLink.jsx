import { Link2 } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import { toast } from '@jasonkeung/design-system/toast';

export default function CopyLink({ path }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(`https://drive.jasonkeung.com/${path}`);
      toast.success('Private link copied. Drive access required.');
    } catch {
      toast.error('Could not copy the link. Copy the address from your browser.');
    }
  }

  return (
    <Button variant="outline" onClick={copy} title="Only people with Drive access can open this link">
      <Link2 aria-hidden="true" /> Copy link
    </Button>
  );
}
