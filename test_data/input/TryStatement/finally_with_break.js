var result = 0;
var finally_ran = 0;

while (true) {
    try {
        result = 1;
        break;
    } finally {
        finally_ran = 1;
    }
    result = 99;  // Should never execute
}

result;
finally_ran;