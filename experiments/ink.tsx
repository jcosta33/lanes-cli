import React, { useEffect, useState } from 'react';
import { render, Text, useApp, useInput, useStdout } from 'ink';

function Chooser() {
  const [choice, setChoice] = useState(0);
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [size, setSize] = useState(() => `${stdout.columns}x${stdout.rows}`);
  useInput((input, key) => {
    if (key.downArrow || input === 'j') setChoice(1);
    if (key.return) {
      console.log(`selected:${choice === 0 ? 'first' : 'second'}`);
      exit();
    }
  });
  useEffect(() => {
    const resize = () => setSize(`${stdout.columns}x${stdout.rows}`);
    stdout.on('resize', resize);
    console.log('input-ready');
    return () => { stdout.off('resize', resize); };
  }, [stdout]);
  return <Text>{choice === 0 ? '> first' : '> second'} size:{size}</Text>;
}

render(<Chooser />);
