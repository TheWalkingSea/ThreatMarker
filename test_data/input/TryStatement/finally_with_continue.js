var result = 0;
var finally_ran = 0;
var iterations = 0;

for (var i = 0; i < 3; i++) {
    iterations++;
    try {
        result = i;
        if (i < 2) {
            continue;
        }
    } finally {
        finally_ran++;
    }
    result = 99;  // Should only execute when i = 2
}

result;
finally_ran;
iterations;