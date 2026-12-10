#!/usr/bin/env perl
# A native model choice can become stale between discovery and setup.
use strict;
use warnings;
use JSON::PP;
$| = 1;
alarm 15;
my ($log, $mode) = @ARGV;
my $json = JSON::PP->new->canonical;
sub options {
    my ($current, $cwd) = @_;
    my @choices = ({value => 'native-large', name => 'Large'}, {value => 'native-small', name => 'Small'});
    if ($mode eq 'context' && defined $cwd && open my $file, '<', "$cwd/model-context") {
        my $context = <$file>;
        push @choices, {value => 'base-only', name => 'Base only'} if $context eq "offered by base\n";
        close $file;
    }
    return {configOptions => [{configId => 'native-model', type => 'select', category => 'model', currentValue => $current, options => [{name => 'Native', options => [@choices]}]}]};
}
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    open my $out, '>>', $log or die "cannot record startup";
    print $out $json->encode($request), "\n";
    close $out;
    my $method = $request->{method} // '';
    my $result;
    if ($method eq 'initialize') {
        $result = {protocolVersion => 2, capabilities => {session => {options => {}, mcp => {stdio => {}}}}, _meta => {acpAdapter => {idle => 1, permissions => 1}}};
    } elsif ($method eq 'session/options') {
        $result = options('native-large', $request->{params}{cwd});
    } elsif ($method eq 'session/new' || $method eq 'session/resume') {
        my $wanted = $request->{params}{configOptions}[0]{value} // 'native-large';
        $result = {sessionId => ($request->{params}{sessionId} // "model-$$"), %{options($mode eq 'fallback' ? 'native-large' : $wanted, $request->{params}{cwd})}};
        $result->{_meta} = $request->{params}{_meta} if exists $request->{params}{_meta};
    } elsif ($method eq '_acp-adapter/session/idle') {
        $result = {idle => JSON::PP::true};
    } elsif ($method eq 'session/prompt') {
        $result = {messageId => "message-$$"};
    } else {
        die "unexpected startup request: $method";
    }
    print $json->encode({jsonrpc => '2.0', id => $request->{id}, result => $result}), "\n";
}
