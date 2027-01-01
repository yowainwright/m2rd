import Link from 'next/link';
import { Button } from '@/app/components/ui/button';
import { Card, CardContent, CardHeader } from '@/app/components/ui/card';

export default function NotFound() {
  return (
    <main className="mx-auto grid min-h-screen max-w-md content-center px-4">
      <Card>
        <CardHeader>
          <h1 className="text-xl font-semibold">Page not found</h1>
          <p className="text-sm text-muted-foreground">Check the link or return to the editor.</p>
        </CardHeader>
        <CardContent>
          <Button asChild>
            <Link href="/">Open m2rd</Link>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
