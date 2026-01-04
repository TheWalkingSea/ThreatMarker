var result = 0;
var finally_ran = 0;

outer: while (true) {
    while (true) {
        try {
            result = 1;
            break outer;
        } finally {
            finally_ran = 1;
        }
        result = 99;
    }
    result = 98;
}

result;
finally_ran;