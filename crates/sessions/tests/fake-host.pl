#!/usr/bin/env perl
# A stand-in for `adroit session-host` in the server's tests: it leaves
# the arguments it was given beside its socket, and the startup it was told
# on its standard input, then listens there.
use strict;
use warnings;
use IO::Socket::UNIX;
use JSON::PP;

# Detached as a real host is, it would outlive the test; it ends by itself.
alarm 30;

my ($socket) = map { $ARGV[$_ + 1] } grep { $ARGV[$_] eq '--socket' } 0 .. $#ARGV;
open my $out, '>', "$socket.args" or die "$socket.args: $!";
print $out encode_json([@ARGV]);
close $out;
if (grep { $_ eq q(--startup-stdin) } @ARGV) {
    local $/;
    my $startup = <STDIN>;
    open my $told, q(>), "$socket.startup" or die "$socket.startup: $!";
    print $told $startup;
    close $told;
}
# An agent that does not take its conversation up in another folder.
if (grep({ $_ eq '--refuse-move' } @ARGV) && grep({ $_ eq '--checkpoint-cwd' } @ARGV)) {
    print STDERR "the agent could not restore the saved session state: it no longer offers the saved model\n";
    exit 1;
}
(my $id = $socket) =~ s{.*/}{};
$id =~ s/\.sock$//;
my ($resume) = map { $ARGV[$_ + 1] } grep { $ARGV[$_] eq '--resume' } 0 .. $#ARGV;
my $session = $resume // "agent-session-$id";
# The real host reclaims a socket pathname its previous process left behind.
unlink $socket or die "unlink $socket: $!" if -S $socket;
my $listener;
if (grep { $_ eq '--bind-before-ready' } @ARGV) {
    $SIG{PIPE} = 'IGNORE';
    $listener = IO::Socket::UNIX->new(Type => SOCK_STREAM(), Local => $socket, Listen => 8) or die "bind: $!";
    select undef, undef, undef, 0.01 until -e "$socket.ready";
}
(my $metadata = $socket) =~ s/\.sock$/.host.json/;
open my $saved, '>', $metadata or die "$metadata: $!";
my @moves = grep({ $_ eq '--bound-to-folder' } @ARGV) ? () : (_meta => {acpAdapter => {checkpointMove => 1}});
print $saved encode_json({hello => {op => 'hello', acp => {protocol => 2, sdk => '5.6.1'}, session => $session}, initialized => {protocolVersion => 2, @moves}});
close $saved;
open my $account, '>', "$socket.account" or die "$socket.account: $!";
print $account $ENV{ACCOUNT} // '';
close $account;
if (grep { $_ eq '--sleep-at-once' } @ARGV) {
    (my $sleeping = $socket) =~ s/\.sock$/.sleeping.json/;
    open my $marker, '>', $sleeping or die "$sleeping: $!";
    print $marker encode_json({version => 1, session => $session, through => 0, instance => $ENV{ADROIT_HOST_INSTANCE}});
    close $marker;
    exit 0;
}
if (grep { $_ eq '--detached-shell' } @ARGV) {
    # As Claude Code runs a command: the agent stays in the host's process
    # group, the shell leads a session of its own, and starts another.
    pipe my $started, my $starting or die "pipe: $!";
    if (!fork) {
        if (!fork) {
            require POSIX;
            POSIX::setsid();
            my $child = fork;
            if ($child) {
                syswrite $starting, "$$ $child\n";
            }
            sleep 30;
            exit 0;
        }
        sleep 30;
        exit 0;
    }
    open my $shell, '>', "$socket.shell" or die "$socket.shell: $!";
    print $shell scalar <$started>;
    close $shell;
}
select undef, undef, undef, 2 if grep { $_ eq '--delay-listen' } @ARGV;
$listener //= IO::Socket::UNIX->new(Type => SOCK_STREAM(), Local => $socket, Listen => 8)
    or die "listen on $socket: $!";
# Answers the status request a listing sends, as a host with nothing
# waiting does; names its agent's session to a subscriber, and ends when
# that subscriber asks it to stop.
while (my $client = $listener->accept) {
    $client->autoflush(1);
    my $line = <$client>;
    if (defined $line && $line =~ /"op":"subscribe"/) {
        print $client qq({"op":"hello","acp":{"protocol":2,"sdk":"5.6.1"},"session":"$session"}\n);
        my $next = <$client>;
        if (defined $next && $next =~ /"op":"stop"/) {
            close $listener;
            # Something its agent started, in its process group, goes on
            # after it ends.
            if (fork) {
                unlink $socket;
                exit 0;
            }
            sleep 30;
            exit 0;
        }
    } elsif (defined $line && $line =~ /"op":"host_sleep"/) {
        select undef, undef, undef, 1 if grep { $_ eq q(--slow-sleep) } @ARGV;
        if (grep { $_ eq '--refuse-sleep' } @ARGV) {
            print $client "\x1e" . encode_json({op => 'host_sleep_refused', reason => 'the session cannot sleep now: its agent is working'}) . "\n";
            close $client;
            next;
        }
        # Asleep as a host that checkpointed its agent is: a marker for this
        # launch, the checkpoint it names and the log's lease.
        (my $base = $socket) =~ s/\.sock$//;
        open my $marker, '>', "$base.sleeping.json" or die "$base.sleeping.json: $!";
        print $marker encode_json({version => 1, session => $session, through => 0, instance => $ENV{ADROIT_HOST_INSTANCE}});
        close $marker;
        open my $checkpoint, '>', "$base.checkpoint.json" or die "$base.checkpoint.json: $!";
        print $checkpoint '{}';
        close $checkpoint;
        open my $lease, '>>', "$base.lease" or die "$base.lease: $!";
        close $lease;
        print $client "\x1e" . encode_json({op => 'host_slept'}) . "\n";
        close $client;
        close $listener;
        unlink $socket;
        exit 0;
    } elsif (defined $line && $line =~ /"op":"host_ask"/) {
        my ($answer) = map { $ARGV[$_ + 1] } grep { $ARGV[$_] eq '--user-says' } 0 .. $#ARGV;
        if ($answer eq 'later') {
            open my $asked, '>', "$socket.asked" or die "$socket.asked: $!";
            close $asked;
            <$client>;
            close $client;
            next;
        }
        my $reply = $answer eq 'nothing'
            ? {op => 'host_ask_refused', reason => 'withdrawn'}
            : {op => 'host_allowed', allowed => $answer eq 'allow' ? JSON::PP::true : JSON::PP::false};
        print $client "\x1e" . encode_json($reply) . "\n";
    } elsif (defined $line) {
        print $client qq({"op":"status","waiting":false,"last":0}\n);
    }
    close $client;
}
