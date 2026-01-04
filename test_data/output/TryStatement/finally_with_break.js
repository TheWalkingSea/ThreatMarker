var result = 0;
var finally_ran = 0;

while (true) {
    try {
        result = 1;
        break;
    } finally {
        finally_ran = 1;
    }
    // Might run if there is no error before break
    result = 99;
}

result;
1;