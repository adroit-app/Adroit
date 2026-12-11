#!/usr/bin/env perl
# A stand-in extension for the host's tests. It writes each method it is
# sent to `log=PATH`, and on each watch tells a meter, `load`, about the
# subject. With `once=PATH`, it ends after its first update unless PATH
# exists, which it makes. With `stray`, it also tells a meter its manifest
# does not declare, and one about a subject nobody watches. With `orphan`,
# what it starts outlives it and holds its output open. With `deaf`, it
# reads nothing once it has answered initialize. With `asking`, it asks its host
# something before it answers shutdown, and answers only once refused. With
# `big=N`, its meter says N bytes. With `settings=PATH`, it writes the
# settings each initialize hands it to PATH. Asked what it provides, it answers with
# the provider and what was asked; with `refuse`, it refuses; with `gone`,
# it ends instead; with `last`, it ends right after it answers. A command
# it runs is answered with what it ran, and shows what it was given, or
# refused with `refuse`. As a
# provider of version control, it keeps the folder `root=PATH` and what is
# under it, as named or where links lead, and its one remote; with `mute`,
# it answers nothing. With `drawing`, it draws the editor `e1` and asks for
# `prompt.send`, and tells it the word `/re` is being completed, before it
# answers what it provides. With `repository=PATH`, on each watch it asks its host
# for the repository PATH lies in, and writes what it is answered to its log.
use strict;
use warnings;
use Cwd qw(realpath);
use JSON::PP;

$| = 1;
# Left behind by a test that failed, it ends by itself.
alarm 30;
my $json = JSON::PP->new->canonical;
my %mode = map { /^([^=]+)=(.*)$/ ? ($1 => $2) : ($_ => 1) } @ARGV;
open my $log, '>>', $mode{log} or die "no log: $!";
$log->autoflush(1);

sub send_line { print $json->encode({jsonrpc => '2.0', %{$_[0]}}), "\n" }

while (my $line = <STDIN>) {
    my $msg = $json->decode($line);
    my $method = $msg->{method};
    if (!defined $method) {
        delete $msg->{jsonrpc};
        delete $msg->{id};
        print $log "answered ", $json->encode($msg), "\n";
        next;
    }
    print $log "$method\n";
    if ($method eq 'initialize') {
        if ($mode{settings}) {
            open my $seen, '>>', $mode{settings} or die;
            print $seen $json->encode($msg->{params}{settings}), "\n";
            close $seen;
        }
        send_line({id => $msg->{id}, result => {protocol => "0.1.0"}});
        sleep 30 if $mode{deaf};
    } elsif ($method eq 'watch') {
        my $subject = $msg->{params}{subject};
        my @meters = ({kind => 'status', id => 'load', text => ($mode{big} ? "x" x $mode{big} : "busy")});
        push @meters, {kind => 'status', id => 'cpu', text => 'hot'} if $mode{stray};
        send_line({method => 'update', params => {subject => {kind => 'session', id => 'nobody'}, contributions => [$meters[0]]}}) if $mode{stray};
        send_line({method => 'update', params => {subject => $subject, contributions => \@meters}});
        send_line({id => 'r', method => 'repository', params => {path => $mode{repository}}})
            if $mode{repository};
        if ($mode{once} && !-e $mode{once}) {
            open my $mark, '>', $mode{once} or die;
            close $mark;
            system("sleep 20 &") if $mode{orphan};
            exit 1;
        }
    } elsif ($method eq 'provide' && $msg->{params}{provider} eq 'vcs') {
        exit 1 if $mode{gone};
        next if $mode{mute};
        if ($msg->{params}{request}{call} eq 'identify') {
            my $path = $msg->{params}{request}{path};
            print $log "identify:$path\n";
            if (-d $path) {
                send_line({id => $msg->{id}, result => "fake:" . $mode{root}});
            } else {
                send_line({id => $msg->{id}, error => {code => -32000, message => 'the working folder is gone'}});
            }
            next;
        }
        if ($msg->{params}{request}{call} eq 'branches') {
            send_line({id => $msg->{id}, result => ['fix-login']});
            next;
        }
        if ($msg->{params}{request}{call} eq 'remotes') {
            send_line({id => $msg->{id}, result => [{name => 'origin', url => 'git@github.com:me/fake.git'}]});
            next;
        }
        my $path = $msg->{params}{request}{path};
        my $under = sub { my ($p, $r) = @_; defined $p && defined $r && index("$p/", "$r/") == 0 };
        my $kept = $mode{root}
            && ($under->($path, $mode{root}) || $under->(realpath($path), realpath($mode{root})));
        send_line({id => $msg->{id}, result => ($kept ? {root => $mode{root}, vcs => 'fake'} : undef)});
    } elsif ($method eq 'provide' && $mode{choices}) {
        open my $choices, '<', $mode{choices} or die $!;
        local $/;
        my $found = $json->decode(<$choices>);
        send_line({id => $msg->{id}, result => $found});
    } elsif ($method eq 'provide') {
        exit 1 if $mode{gone};
        if ($mode{drawing}) {
            send_line({method => 'draw', params => {editor => 'e1', lines => [{text => 'hi'}], cursor => {line => 0, column => 2}, mode => 'insert', popup => undef, cmdline => undef}});
            send_line({method => 'act', params => {editor => 'e1', action => 'prompt.send'}});
            send_line({method => 'complete', params => {editor => 'e1', word => '/re', column => 4}});
        }
        if ($mode{refuse}) {
            send_line({id => $msg->{id}, error => {code => -32000, message => 'not now'}});
        } else {
            send_line({id => $msg->{id}, result => {provider => $msg->{params}{provider}, asked => $msg->{params}{request}}});
            exit 1 if $mode{last};
        }
    } elsif ($method eq 'command') {
        if ($mode{refuse}) {
            send_line({id => $msg->{id}, error => {code => -32000, message => 'not now'}});
        } else {
            my %result = (message => "ran $msg->{params}{id}");
            $result{view} = {as => 'text', text => '' . $json->encode($msg->{params}{argument})}
                if exists $msg->{params}{argument};
            send_line({id => $msg->{id}, result => \%result});
        }
    } elsif ($method eq "shutdown") {
        if ($mode{asking}) {
            send_line({id => "q", method => "anything"});
            my $refused = $json->decode(scalar <STDIN>);
            print $log "refused\n" if $refused->{error};
        }
        send_line({id => $msg->{id}, result => undef});
    } elsif ($method eq 'exit') {
        exit 0;
    }
}
